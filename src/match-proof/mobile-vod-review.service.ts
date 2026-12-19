import { Injectable } from '@nestjs/common';
import type { MatchRoom, MatchStream } from '@prisma/client';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../database/prisma.service';
import { DualStreamFusionService } from './dual-stream-fusion.service';
import { evaluateMobileRead, mobileEvidence, reportConflict } from './mobile-vod.util';
import { StreamValidationService } from './stream-validation.service';
import { StreamContentAnalysisService } from './stream-content-analysis.service';
import { VodScoreVisionService } from './vod-score-vision.service';
import { vodKickoffOffsetSecFromStream } from './score-timeline.util';

type Room = MatchRoom & {
  match: { player1Id: string; player2Id: string };
  streams: MatchStream[];
};
type Binding = z.infer<typeof mobileEvidence>['streams'][number];
const run = promisify(execFile);

@Injectable()
export class MobileVodReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly validation: StreamValidationService,
    private readonly content: StreamContentAnalysisService,
    private readonly vision: VodScoreVisionService,
    private readonly fusion: DualStreamFusionService,
  ) {}

  /** Only a bound, validated archive is sampled; extra submissions cannot replace it. */
  private async analyze(
    room: Room,
    binding: Binding,
    streamId: string,
    names: Map<string, string>,
  ) {
    const youtube = binding.platform === 'YOUTUBE';
    if (youtube) {
      if (binding.videoId) {
        await this.prisma.matchStream.update({
          where: { id: streamId },
          data: { streamUrl: `https://www.youtube.com/watch?v=${binding.videoId}` },
        });
      }
      await this.validation.syncYouTubeStreamRecording(streamId);
    } else {
      await this.validation.syncTwitchStreamRecording(streamId);
    }
    const validation = await this.validation.validateStream(streamId);
    const stream = await this.prisma.matchStream.findUniqueOrThrow({ where: { id: streamId } });
    if (
      !validation.isValid ||
      !stream.streamId ||
      !stream.streamStartedAt ||
      !stream.vodAvailable ||
      stream.isLiveVerified
    )
      throw new Error('ARCHIVE_UNAVAILABLE');
    const archiveId = stream.streamId;
    if (
      !(youtube ? /^[\w-]{11}$/ : /^\d+$/).test(archiveId) ||
      !(await this.validation.matchesMobileBroadcast(
        binding.platform,
        archiveId,
        binding.subject,
        binding.videoId,
      ))
    ) {
      throw new Error('BROADCAST_MISMATCH');
    }
    const url = youtube
      ? await this.youtubePlayback(archiveId)
      : await this.validation.resolveTwitchVodPlaylistUrlForFfmpeg(
          `https://www.twitch.tv/videos/${archiveId}`,
        );
    if (!url) throw new Error('PLAYBACK_UNAVAILABLE');
    const kickoff =
      stream.vodKickoffOffsetOverrideSec ??
      vodKickoffOffsetSecFromStream(stream.streamStartedAt, room.matchStartedAt);
    const duration = Math.round(
      (room.matchEndedAt!.getTime() - room.matchStartedAt!.getTime()) / 1000,
    );
    const samples = [
      0,
      8,
      20,
      ...[0.15, 0.33, 0.55, 0.75, 0.9].map((p) => Math.round(duration * p)),
      duration - 15,
      duration - 6,
      duration - 1,
      duration + 4,
    ];
    const offsets: number[] = [];
    const frames: Buffer[] = [];
    for (const sec of [...new Set(samples)].sort((a, b) => a - b)) {
      if (sec < 0 || sec > duration + 4) continue;
      const frame = await this.content.grabVodFrame(url, kickoff + sec);
      if (frame) {
        offsets.push(kickoff + sec);
        frames.push(frame);
      }
    }
    if (frames.length < 4) throw new Error('MISSING_FOOTAGE');
    const kits = [room.player1KitColor, room.player2KitColor].filter((k): k is string => !!k);
    const { read, model } = await this.vision.reviewMobileFrames(frames, offsets, kits);
    const assessment = evaluateMobileRead(
      read,
      room,
      binding.playerId,
      names,
      offsets,
      kickoff,
      duration,
      this.config.get('VOD_SCORE_AGENT_MIN_CONFIDENCE'),
    );
    return { ...assessment, streamId, archiveId, model, read, offsets, kickoff };
  }

  // ffmpeg cannot seek in a YouTube HTML watch page. Resolve a temporary media URL
  // without shell interpolation, playlists, user config, downloads or persisted links.
  private async youtubePlayback(id: string) {
    try {
      const { stdout } = await run(
        'yt-dlp',
        [
          '--ignore-config',
          '--no-playlist',
          '-g',
          '-f',
          'bv[height<=1080]/b',
          `https://www.youtube.com/watch?v=${id}`,
        ],
        { timeout: 30_000 },
      );
      const url = new URL(stdout.trim());
      if (url.protocol === 'https:' && url.hostname.endsWith('.googlevideo.com')) return url.href;
    } catch {
      return null;
    }
    return null;
  }

  async review(room: Room) {
    const parsed = mobileEvidence.safeParse(room.mobileStreamEvidence);
    const players = [room.match.player1Id, room.match.player2Id];
    if (
      !parsed.success ||
      parsed.data.streams.some(
        (b) =>
          !players.includes(b.playerId) ||
          (b.platform === 'TWITCH'
            ? !/^#?[\w]{1,25}$/.test(b.subject)
            : !/^[\w-]+$/.test(b.subject) || (!!b.videoId && !/^[\w-]{11}$/.test(b.videoId))),
      ) ||
      new Set(parsed.data.streams.map((b) => b.playerId)).size !== parsed.data.streams.length
    ) {
      await this.saveReason(room.id, ['INVALID_BROADCAST_BINDINGS']);
      return false;
    }
    const links = await this.prisma.gamingPlatformLink.findMany({
      where: { userId: { in: players }, platform: { in: ['MOBILE', 'IOS', 'ANDROID'] } },
      select: { userId: true, platformId: true },
    });
    const names = new Map(links.map((link) => [link.userId, link.platformId]));
    const reasons = new Set<string>();
    if (parsed.data.gaps.length) reasons.add('COVERAGE_GAP');
    const results: Awaited<ReturnType<MobileVodReviewService['analyze']>>[] = [];
    for (const binding of parsed.data.streams) {
      // Full-time can race an interrupted implicit stream insert. Reconstruct
      // only from the server's kickoff snapshot, never an arbitrary submitted URL.
      const stream =
        room.streams.find(
          (s) => s.playerId === binding.playerId && s.platform === binding.platform,
        ) ??
        (await this.prisma.matchStream.create({
          data: {
            matchRoomId: room.id,
            playerId: binding.playerId,
            platform: binding.platform,
            streamUrl:
              binding.platform === 'TWITCH'
                ? `https://www.twitch.tv/${binding.subject.replace(/^#/, '')}`
                : `https://www.youtube.com/channel/${binding.subject}`,
          },
        }));
      try {
        const result = await this.analyze(room, binding, stream.id, names);
        results.push(result);
        result.reasons.forEach((reason) => reasons.add(reason));
      } catch (error) {
        const reason =
          error instanceof Error && /^[A-Z_]+$/.test(error.message)
            ? error.message
            : 'ANALYSIS_FAILED';
        reasons.add(reason);
        await this.prisma.matchStream.update({
          where: { id: stream.id },
          data: {
            contentAnalysisStatus: 'FAILED',
            contentAnalysisAt: new Date(),
            contentAnalysisError: reason,
          },
        });
      }
    }
    const [first, second] = results;
    const comparison = second ? this.fusion.fuseTimelines(first.points, second.points) : null;
    const scores = first?.scores;
    if (
      second &&
      (!comparison?.aligned ||
        scores?.player1Score !== second.scores?.player1Score ||
        scores?.player2Score !== second.scores?.player2Score)
    )
      reasons.add('STREAM_CONFLICT');
    const latest = await this.prisma.matchRoom.findUniqueOrThrow({ where: { id: room.id } });
    if (scores && reportConflict(latest, scores)) reasons.add('REPORT_CONFLICT');
    const valid = !!scores && !reasons.size;
    for (const r of results) {
      await this.prisma.matchStream.update({
        where: { id: r.streamId },
        data: {
          contentAnalysisStatus: 'COMPLETED',
          contentAnalysisAt: new Date(),
          contentAnalysisError: null,
          contentAnalysisSummary: {
            mobilePilot: true,
            validity: valid ? 'VALID' : 'INCONCLUSIVE',
            reasonCodes: [...reasons],
            model: r.model,
            agentConfidence: r.read.confidence,
            archiveId: r.archiveId,
            vodKickoffOffsetSec: r.kickoff,
            evidenceOffsetsSec: r.offsets,
            observations: r.read,
            scoreTimelineSamples: r.points,
            dualStreamDivergent: reasons.has('STREAM_CONFLICT'),
            dualStreamDetails: comparison?.details ?? null,
            resolvedPlayer1Score: valid ? scores.player1Score : null,
            resolvedPlayer2Score: valid ? scores.player2Score : null,
            outcome: !valid
              ? 'INCONCLUSIVE'
              : scores.player1Score === scores.player2Score
                ? 'DRAW'
                : scores.player1Score > scores.player2Score
                  ? 'PLAYER_1'
                  : 'PLAYER_2',
          },
        },
      });
    }
    await this.saveReason(room.id, [...reasons]);
    return results.length < parsed.data.streams.length;
  }

  private async saveReason(matchRoomId: string, reasons: string[]) {
    await this.prisma.matchReview.updateMany({
      where: { matchRoomId, decision: 'PENDING' },
      data: {
        autoApproveAt: null,
        reason: `MOBILE_PILOT: ${reasons.join(', ') || 'HUMAN_REVIEW_REQUIRED'}`,
      },
    });
  }
}
