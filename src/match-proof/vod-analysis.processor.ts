import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  ContentAnalysisStatus,
  ProofValidationStatus,
  StreamPlatform,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { RiskScoringService } from '../risk-scoring/risk-scoring.service';
import { VodAnalysisQueueService } from './vod-analysis-queue.service';
import { StreamContentAnalysisService } from './stream-content-analysis.service';
import { StreamValidationService } from './stream-validation.service';
import { DualStreamFusionService } from './dual-stream-fusion.service';
import { TeamCrestDetectionService } from './team-crest-detection.service';
import {
  alignTimelineToMatchKickoff,
  evaluateScoreMonotonicity,
  finalScoresFromTimeline,
  vodKickoffOffsetSecFromStream,
} from './score-timeline.util';
import {
  overheadNameplateLikelyForeign,
  resolveHomeAwayUserIds,
  vodBroadcastScoresMatchRoomLive,
  vodBroadcastToPlayerScores,
} from './vod-gaming-identity.util';
import { VodScoreAgentService } from './vod-score-agent.service';

@Injectable()
export class VodAnalysisProcessor {
  private readonly logger = new Logger(VodAnalysisProcessor.name);
  private warnedMissingVodJobModel = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly contentAnalysis: StreamContentAnalysisService,
    private readonly streamValidation: StreamValidationService,
    private readonly dualFusion: DualStreamFusionService,
    private readonly teamCrests: TeamCrestDetectionService,
    private readonly riskScoring: RiskScoringService,
    private readonly vodAnalysisQueue: VodAnalysisQueueService,
    private readonly vodScoreAgent: VodScoreAgentService,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async processPendingJobs(): Promise<void> {
    const jobs = this.prisma.vodAnalysisJob;
    if (!jobs) {
      if (!this.warnedMissingVodJobModel) {
        this.warnedMissingVodJobModel = true;
        this.logger.error(
          'Prisma client has no vodAnalysisJob model. Run `yarn prisma generate` (Node >= 18). VOD queue is disabled until then.',
        );
      }
      return;
    }

    const vodEnabled = this.configService.get('VOD_ANALYSIS_ENABLED');
    if (!vodEnabled) {
      const anyPending = await jobs.findFirst({
        where: { status: 'PENDING' },
        select: { id: true },
      });
      if (!anyPending) return;
    }

    const job = await jobs.findFirst({
      where: { status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
    });
    if (!job) return;

    const locked = await jobs.updateMany({
      where: { id: job.id, status: 'PENDING' },
      data: {
        status: 'PROCESSING',
        lockedAt: new Date(),
        attempts: { increment: 1 },
      },
    });
    if (locked.count === 0) return;

    try {
      await this.runAnalysisForRoom(job.matchRoomId);
      await jobs.update({
        where: { id: job.id },
        data: { status: 'COMPLETED', lastError: null },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`VOD analysis job ${job.id} failed: ${msg}`);
      await jobs.update({
        where: { id: job.id },
        data: {
          status: 'FAILED',
          lastError: msg.slice(0, 2000),
        },
      });
    }
  }

  /**
   * Re-enqueue VOD when a prior run completed but VALID Twitch/YouTube streams are still
   * PENDING or FAILED (common when the archive URL is not ready immediately after end match).
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async reenqueueRoomsWithStaleStreamAnalysis(): Promise<void> {
    const jobs = this.prisma.vodAnalysisJob;
    if (!jobs) return;
    if (!this.configService.get('VOD_STALE_STREAM_REANALYSIS')) return;

    const cooldownMin = this.configService.get(
      'VOD_STALE_REANALYSIS_COOLDOWN_MINUTES',
    );
    const maxRuns = this.configService.get('VOD_STALE_REANALYSIS_MAX_JOB_RUNS');
    const staleThreshold = new Date(Date.now() - cooldownMin * 60_000);

    const rooms = await this.prisma.matchRoom.findMany({
      where: {
        matchEndedAt: { not: null },
        vodAnalysisJobs: {
          some: {
            status: 'COMPLETED',
            updatedAt: { lte: staleThreshold },
            attempts: { lt: maxRuns },
          },
        },
        streams: {
          some: {
            validationStatus: ProofValidationStatus.VALID,
            platform: { in: [StreamPlatform.TWITCH, StreamPlatform.YOUTUBE] },
            OR: [
              { contentAnalysisStatus: ContentAnalysisStatus.PENDING },
              { contentAnalysisStatus: ContentAnalysisStatus.FAILED },
            ],
          },
        },
      },
      select: {
        id: true,
        vodAnalysisJobs: {
          where: { status: 'COMPLETED' },
          select: { updatedAt: true, attempts: true },
          take: 1,
        },
      },
      take: 25,
    });

    rooms.sort(
      (a, b) =>
        (a.vodAnalysisJobs[0]?.updatedAt.getTime() ?? 0) -
        (b.vodAnalysisJobs[0]?.updatedAt.getTime() ?? 0),
    );

    for (const room of rooms) {
      const res = await this.vodAnalysisQueue.enqueueForRoom(room.id);
      if (res.ok) {
        this.logger.log(
          `Stale-stream VOD re-enqueue for room ${room.id} (job attempts ${room.vodAnalysisJobs[0]?.attempts ?? '?'})`,
        );
      } else if (res.reason) {
        this.logger.debug(
          `Stale-stream VOD re-enqueue skipped for room ${room.id}: ${res.reason}`,
        );
      }
    }
  }

  private async runAnalysisForRoom(matchRoomId: string): Promise<void> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      include: {
        streams: true,
        match: {
          select: {
            id: true,
            player1Id: true,
            player2Id: true,
            seasonId: true,
          },
        },
      },
    });
    if (!room?.matchEndedAt || !room.matchStartedAt) {
      throw new Error('Room missing match window');
    }

    const roomRow = room as typeof room & {
      player1Side?: string | null;
      player2Side?: string | null;
    };

    const matchDurationSec = Math.max(
      30,
      Math.round(
        (room.matchEndedAt.getTime() - room.matchStartedAt.getTime()) / 1000,
      ),
    );

    const validStreams = room.streams.filter(
      (s) =>
        s.validationStatus === ProofValidationStatus.VALID &&
        (s.platform === StreamPlatform.TWITCH ||
          s.platform === StreamPlatform.YOUTUBE),
    );

    const { player1Id, player2Id } = room.match;
    const gamingLinks = await this.prisma.gamingPlatformLink.findMany({
      where: { userId: { in: [player1Id, player2Id] } },
      select: { userId: true, platformId: true },
    });
    const allPlatformIds = gamingLinks.map((l) => l.platformId);

    const { homeUserId, awayUserId } = resolveHomeAwayUserIds(
      player1Id,
      player2Id,
      roomRow.player1Side,
      roomRow.player2Side,
    );

    const teamDetectionResult = (
      this.prisma as unknown as {
        teamDetectionResult: {
          create: (args: {
            data: {
              matchRoomId: string;
              userId: string;
              detectedClubKey: string;
              confidence: number;
              frameOffsetMs: number;
            };
          }) => Promise<unknown>;
        };
      }
    ).teamDetectionResult;

    const timelines: Array<{
      streamId: string;
      points: import('./score-timeline.util').ScoreTimelinePoint[];
    }> = [];

    for (const stream of validStreams) {
      let watchUrl = await this.streamValidation.resolveReplayWatchUrl(
        stream.platform,
        stream.streamUrl,
      );
      if (!watchUrl) {
        await this.prisma.matchStream.update({
          where: { id: stream.id },
          data: {
            contentAnalysisStatus: 'FAILED',
            contentAnalysisError: 'Could not resolve VOD watch URL',
            contentAnalysisAt: new Date(),
          } as Record<string, unknown>,
        });
        continue;
      }

      if (stream.platform === StreamPlatform.TWITCH) {
        const usherUrl =
          await this.streamValidation.resolveTwitchVodPlaylistUrlForFfmpeg(
            watchUrl,
          );
        if (usherUrl) {
          watchUrl = usherUrl;
        } else {
          this.logger.warn(
            `Twitch VOD analysis: could not resolve HLS playlist for ${watchUrl}`,
          );
          await this.prisma.matchStream.update({
            where: { id: stream.id },
            data: {
              contentAnalysisStatus: 'FAILED',
              contentAnalysisError:
                'Could not resolve Twitch VOD playback (usher) URL for ffmpeg',
              contentAnalysisAt: new Date(),
            } as Record<string, unknown>,
          });
          continue;
        }
      }

      const vodKickoffOffsetSec = vodKickoffOffsetSecFromStream(
        stream.streamStartedAt,
        room.matchStartedAt,
      );

      const verifiedFromFrames =
        await this.contentAnalysis.verificationCodeVisibleInEarlyFrames(
          watchUrl,
          room.verificationCode,
          vodKickoffOffsetSec,
        );
      const verifiedFromTitle =
        await this.streamValidation.streamMetadataContainsVerificationCode(
          stream.platform,
          stream.streamUrl,
          room.verificationCode,
        );
      const verified = verifiedFromFrames || verifiedFromTitle;

      let timeline = await this.contentAnalysis.buildScoreTimelineFromVod(
        watchUrl,
        matchDurationSec,
        vodKickoffOffsetSec,
      );
      timeline = alignTimelineToMatchKickoff(
        timeline,
        stream.streamStartedAt,
        room.matchStartedAt,
      );

      const mono = evaluateScoreMonotonicity(timeline);
      const finalT = finalScoresFromTimeline(timeline);

      const sampleMatchRelSec = Math.min(
        Math.max(20, Math.floor(matchDurationSec * 0.35)),
        Math.max(20, matchDurationSec - 1),
      );
      const sampleSec = vodKickoffOffsetSec + sampleMatchRelSec;
      const midFrame = await this.contentAnalysis.grabVodFrame(
        watchUrl,
        sampleSec,
      );

      let crestMatchesLogged = 0;
      if (midFrame && (homeUserId || awayUserId)) {
        const crestHits = await this.teamCrests.matchCrestsInFrame(midFrame);
        for (const m of crestHits) {
          const uid = m.side === 'left' ? homeUserId : awayUserId;
          if (!uid) continue;
          const confidence = Math.max(
            0,
            Math.min(1, 1 - m.hammingDistance / 64),
          );
          await teamDetectionResult.create({
            data: {
              matchRoomId,
              userId: uid,
              detectedClubKey: m.clubKey,
              confidence,
              frameOffsetMs: sampleSec * 1000,
            },
          });
          crestMatchesLogged++;
        }
      }

      const nameplateOcr =
        await this.contentAnalysis.sampleOverheadNameplateOcr(
          watchUrl,
          sampleSec,
        );
      const overheadNameplateForeign =
        allPlatformIds.length > 0 &&
        overheadNameplateLikelyForeign(nameplateOcr, allPlatformIds);

      const agentOutcome = await this.vodScoreAgent.extractFinalScore(
        watchUrl,
        matchDurationSec,
        vodKickoffOffsetSec,
      );
      const agentResult = agentOutcome.scores;

      const minAgentConf = this.configService.get(
        'VOD_SCORE_AGENT_MIN_CONFIDENCE',
      );
      const finalHudFromAgent =
        agentResult && agentResult.confidence >= minAgentConf
          ? {
              homeScore: agentResult.homeScore,
              awayScore: agentResult.awayScore,
            }
          : null;
      const effectiveFinalHud = finalT ?? finalHudFromAgent;

      /** Broadcast HUD is home/away; room scores are P1 vs P2 — must map via {@link resolveHomeAwayUserIds}. */
      const vodScoreDetail = effectiveFinalHud
        ? vodBroadcastScoresMatchRoomLive(
            effectiveFinalHud.homeScore,
            effectiveFinalHud.awayScore,
            room.livePlayer1Score,
            room.livePlayer2Score,
            player1Id,
            player2Id,
            roomRow.player1Side,
            roomRow.player2Side,
          )
        : null;
      const vodMatchesLive = vodScoreDetail?.matches ?? false;

      const resolvedFromVod = effectiveFinalHud
        ? vodBroadcastToPlayerScores(
            effectiveFinalHud.homeScore,
            effectiveFinalHud.awayScore,
            player1Id,
            player2Id,
            roomRow.player1Side,
            roomRow.player2Side,
          )
        : null;

      const summary = {
        vodKickoffOffsetSec,
        verificationCodeFound: verified,
        verificationCodeFromFrames: verifiedFromFrames,
        verificationCodeFromTitle: verifiedFromTitle,
        timelineSampleCount: timeline.length,
        monotonicityOk: mono.ok,
        monotonicityViolations: mono.violations.slice(0, 5),
        finalHomeScore: effectiveFinalHud?.homeScore ?? null,
        finalAwayScore: effectiveFinalHud?.awayScore ?? null,
        finalHudFromTimeline: finalT != null,
        finalHudFromAgentFallback: finalT == null && finalHudFromAgent != null,
        roomLiveP1: room.livePlayer1Score,
        roomLiveP2: room.livePlayer2Score,
        vodScoreMatchMode: vodScoreDetail?.mode ?? null,
        expectedHudHome: vodScoreDetail?.expectedHudHome ?? null,
        expectedHudAway: vodScoreDetail?.expectedHudAway ?? null,
        vodScoreMatchesLive: vodMatchesLive,
        resolvedPlayer1Score: resolvedFromVod?.player1Score ?? null,
        resolvedPlayer2Score: resolvedFromVod?.player2Score ?? null,
        agentFinalHomeScore: agentResult?.homeScore ?? null,
        agentFinalAwayScore: agentResult?.awayScore ?? null,
        agentConfidence: agentResult?.confidence ?? null,
        agentSource: agentResult?.source ?? null,
        agentSamplesAttempted: agentOutcome.samplesAttempted,
        agentSamplesSucceeded: agentOutcome.samplesSucceeded,
        agentDisabled: agentOutcome.agentDisabled,
        crestSamplesWritten: crestMatchesLogged,
        nameplateOcrSnippet: nameplateOcr
          ? nameplateOcr.slice(0, 200)
          : null,
        overheadNameplateForeign,
      };

      await this.prisma.matchStream.update({
        where: { id: stream.id },
        data: {
          streamVerified: verified,
          streamVerifiedAt: verified ? new Date() : null,
          contentAnalysisStatus: 'COMPLETED',
          contentAnalysisError: null,
          contentAnalysisAt: new Date(),
          contentAnalysisSummary: summary as object,
        } as Record<string, unknown>,
      });

      timelines.push({ streamId: stream.id, points: timeline });
    }

    if (timelines.length >= 2) {
      const fusion = this.dualFusion.fuseTimelines(
        timelines[0].points,
        timelines[1].points,
      );
      const roomSummary = {
        dualStreamAligned: fusion.aligned,
        dualStreamDivergent: fusion.divergent,
        dualStreamDetails: fusion.details,
      };
      for (const t of timelines) {
        const existing = await (
          this.prisma as unknown as {
            matchStream: {
              findUnique: (args: {
                where: { id: string };
                select: { contentAnalysisSummary: true };
              }) => Promise<{ contentAnalysisSummary: unknown } | null>;
            };
          }
        ).matchStream.findUnique({
          where: { id: t.streamId },
          select: { contentAnalysisSummary: true },
        });
        const prev = (existing as { contentAnalysisSummary?: object } | null)
          ?.contentAnalysisSummary as Record<string, unknown> | undefined;
        await this.prisma.matchStream.update({
          where: { id: t.streamId },
          data: {
            contentAnalysisSummary: {
              ...(prev ?? {}),
              ...roomSummary,
            } as object,
          } as Record<string, unknown>,
        });
      }
    }

    await this.riskScoring.assessMatch(matchRoomId);
  }
}
