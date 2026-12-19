import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  ContentAnalysisStatus,
  Prisma,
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
  alignTimelineToVodKickoffOffsetSec,
  evaluateScoreMonotonicity,
  lastRawSampleScoresFromTimeline,
  sanitizeTimeline,
  selectReliableFinalScoresFromTimeline,
  vodKickoffOffsetSecFromStream,
} from './score-timeline.util';
import {
  overheadNameplateLikelyForeign,
  resolveHomeAwayUserIds,
  vodBroadcastScoresMatchRoomLive,
  vodBroadcastToPlayerScores,
} from './vod-gaming-identity.util';
import { VodScoreAgentService } from './vod-score-agent.service';
import { selectEffectiveFinalHud } from './vod-final-hud-selection.util';
import { TeamColorAgentService } from './team-color-agent.service';
import { VOD_FORCE_REANALYZE_SENTINEL } from './vod-analysis-queue.service';
import { VodEscalationService } from './vod-escalation.service';
import { MobileVodReviewService } from './mobile-vod-review.service';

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
    private readonly teamColorAgent: TeamColorAgentService,
    private readonly vodEscalation: VodEscalationService,
    private readonly mobileReview: MobileVodReviewService,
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

    const lockedAt = new Date();
    const locked = await jobs.updateMany({
      where: { id: job.id, status: 'PENDING' },
      data: {
        status: 'PROCESSING',
        lockedAt,
        attempts: { increment: 1 },
      },
    });
    if (locked.count === 0) return;

    try {
      await this.runAnalysisForRoom(job.matchRoomId, {
        forceReanalysis: job.lastError === VOD_FORCE_REANALYZE_SENTINEL,
        targetPlayerId: job.targetPlayerId ?? null,
      });
      await jobs.updateMany({
        where: { id: job.id, status: 'PROCESSING', lockedAt },
        data: { status: 'COMPLETED', lastError: null },
      });
      await this.vodEscalation.checkAndEscalateIfNoResult(job.matchRoomId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`VOD analysis job ${job.id} failed: ${msg}`);
      await jobs.updateMany({
        where: { id: job.id, status: 'PROCESSING', lockedAt },
        data: {
          status: 'FAILED',
          lastError: msg.slice(0, 2000),
        },
      });
      await this.vodEscalation.checkAndEscalateIfNoResult(job.matchRoomId);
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
        mobileStreamEvidence: { equals: Prisma.DbNull },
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
            platform: { in: [StreamPlatform.TWITCH, StreamPlatform.YOUTUBE] },
            OR: [
              // Stream is VALID but content analysis never completed (the common retry case)
              {
                validationStatus: ProofValidationStatus.VALID,
                OR: [
                  { contentAnalysisStatus: ContentAnalysisStatus.PENDING },
                  { contentAnalysisStatus: ContentAnalysisStatus.FAILED },
                ],
              },
              // Stream is still PENDING validation — VOD archive not ready yet when the
              // first analysis run executed. Re-enqueue so the processor can try to sync it.
              { validationStatus: ProofValidationStatus.PENDING },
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

  private async runAnalysisForRoom(
    matchRoomId: string,
    options?: { forceReanalysis?: boolean; targetPlayerId?: string | null },
  ): Promise<void> {
    let room = await this.prisma.matchRoom.findUnique({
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

    if (room.mobileStreamEvidence != null) {
      const retry = await this.mobileReview.review(room);
      await this.riskScoring.assessMatch(matchRoomId);
      if (retry) throw new Error('Mobile recording unavailable; see review evidence');
      return;
    }

    if (room.scoreAgreementStatus === 'AGREED' && !options?.forceReanalysis) {
      this.logger.log(
        `Skipping VOD analysis for room ${matchRoomId} — scores already agreed by both players`,
      );
      return;
    }
    if (room.scoreAgreementStatus === 'AGREED' && options?.forceReanalysis) {
      this.logger.log(
        `Running forced VOD reanalysis for agreed room ${matchRoomId}`,
      );
    }

    const roomRow = room as typeof room & {
      player1Side?: string | null;
      player2Side?: string | null;
      player1KitColor?: string | null;
      player2KitColor?: string | null;
    };

    const matchDurationSec = Math.max(
      30,
      Math.round(
        (room.matchEndedAt.getTime() - room.matchStartedAt.getTime()) / 1000,
      ),
    );

    // Attempt to upgrade any PENDING Twitch/YouTube streams before the VALID filter runs.
    // The VOD archive URL is often not available immediately after the broadcast ends, so
    // the first analysis run (30s after match end) can find all streams still PENDING.
    // Syncing here lets each retry attempt pull a fresh VOD URL and re-validate.
    const targetPid = options?.targetPlayerId ?? null;
    const pendingStreams = room.streams.filter((s) => {
      if (targetPid && s.playerId !== targetPid) return false;
      return (
        s.validationStatus === ProofValidationStatus.PENDING &&
        (s.platform === StreamPlatform.TWITCH ||
          s.platform === StreamPlatform.YOUTUBE)
      );
    });
    if (pendingStreams.length > 0) {
      this.logger.log(
        `Room ${matchRoomId}: attempting to sync ${pendingStreams.length} PENDING stream(s) before VOD analysis`,
      );
      for (const s of pendingStreams) {
        try {
          if (s.platform === StreamPlatform.TWITCH) {
            await this.streamValidation.syncTwitchStreamRecording(s.id);
          } else {
            await this.streamValidation.syncYouTubeStreamRecording(s.id);
          }
          await this.streamValidation.validateStream(s.id);
        } catch (syncErr) {
          this.logger.warn(
            `Stream sync failed for ${s.id} (${s.platform}): ${syncErr instanceof Error ? syncErr.message : String(syncErr)}`,
          );
        }
      }

      // Reload the room so the filter below sees fresh validationStatus values.
      const reloaded = await this.prisma.matchRoom.findUnique({
        where: { id: matchRoomId },
        include: {
          streams: true,
          match: { select: { id: true, player1Id: true, player2Id: true, seasonId: true } },
        },
      });
      if (reloaded) {
        room = reloaded;
      }
    }

    let validStreams = room.streams.filter(
      (s) =>
        s.validationStatus === ProofValidationStatus.VALID &&
        (s.platform === StreamPlatform.TWITCH ||
          s.platform === StreamPlatform.YOUTUBE),
    );
    if (targetPid) {
      validStreams = validStreams.filter((s) => s.playerId === targetPid);
      if (validStreams.length === 0) {
        throw new Error(
          'No VALID Twitch/YouTube stream for the selected player — check URL validation or choose “All streams”.',
        );
      }
    }

    const { player1Id, player2Id } = room.match;
    const gamingLinks = await this.prisma.gamingPlatformLink.findMany({
      where: { userId: { in: [player1Id, player2Id] } },
      select: { userId: true, platformId: true },
    });
    const allPlatformIds = gamingLinks.map((l) => l.platformId);
    const player1Usernames = gamingLinks
      .filter((l) => l.userId === player1Id)
      .map((l) => l.platformId.trim())
      .filter((id) => id.length > 0);
    const player2Usernames = gamingLinks
      .filter((l) => l.userId === player2Id)
      .map((l) => l.platformId.trim())
      .filter((id) => id.length > 0);
    const scoreOcrContext = {
      player1Usernames,
      player2Usernames,
    };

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

    const replayMatchWindow = {
      matchStartedAt: room.matchStartedAt,
      matchEndedAt: room.matchEndedAt,
    };

    for (const stream of validStreams) {
      let watchUrl = await this.streamValidation.resolveReplayWatchUrl(
        stream.platform,
        stream.streamUrl,
        false,
        replayMatchWindow,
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

      const vodKickoffOffsetApiSec = vodKickoffOffsetSecFromStream(
        stream.streamStartedAt,
        room.matchStartedAt,
      );

      let vodKickoffAnchorSource: 'admin_override' | 'vod_code_scan' | 'api_timestamps';
      let scanHitSec: number | null = null;
      let scanMatchedToken: 'verification' | 'room' | null = null;
      let scanProbesUsed = 0;

      let effectiveVodKickoffOffsetSec: number;
      const overrideSec = stream.vodKickoffOffsetOverrideSec;
      if (overrideSec != null && overrideSec >= 0) {
        effectiveVodKickoffOffsetSec = overrideSec;
        vodKickoffAnchorSource = 'admin_override';
      } else {
        const scan = await this.contentAnalysis.findKickoffAnchorOnVod(
          watchUrl,
          room.verificationCode,
          room.roomCode,
          vodKickoffOffsetApiSec,
        );
        scanProbesUsed = scan.probesUsed;
        scanHitSec = scan.offsetSec;
        scanMatchedToken = scan.matchedToken;
        effectiveVodKickoffOffsetSec =
          scan.offsetSec != null ? scan.offsetSec : vodKickoffOffsetApiSec;
        vodKickoffAnchorSource =
          scan.offsetSec != null ? 'vod_code_scan' : 'api_timestamps';
      }

      const titleFlags =
        await this.streamValidation.getStreamTitleRoomVerificationMatch(
          stream.platform,
          stream.streamUrl,
          room.roomCode,
          room.verificationCode,
        );
      const titleMatchVerification = titleFlags.matchedVerification;
      const titleMatchRoomCode = titleFlags.matchedRoomCode;
      const verifiedFromTitle = titleMatchVerification || titleMatchRoomCode;

      const verifiedFromFrames =
        await this.contentAnalysis.verificationCodeVisibleInEarlyFrames(
          watchUrl,
          room.verificationCode,
          effectiveVodKickoffOffsetSec,
        );
      const verified = verifiedFromFrames || verifiedFromTitle;

      let timeline = await this.contentAnalysis.buildScoreTimelineFromVod(
        watchUrl,
        matchDurationSec,
        effectiveVodKickoffOffsetSec,
        scoreOcrContext,
      );
      timeline = alignTimelineToVodKickoffOffsetSec(
        timeline,
        effectiveVodKickoffOffsetSec,
      );

      const sanitized = sanitizeTimeline(timeline);
      const sanitizedTimeline = sanitized.points;

      const mono = evaluateScoreMonotonicity(sanitizedTimeline);
      const timelineFinal = selectReliableFinalScoresFromTimeline(
        sanitizedTimeline,
      );
      const finalT = timelineFinal.finalScores;
      const finalTRawLast = lastRawSampleScoresFromTimeline(sanitizedTimeline);

      const sampleMatchRelSec = Math.min(
        Math.max(20, Math.floor(matchDurationSec * 0.35)),
        Math.max(20, matchDurationSec - 1),
      );
      const sampleSec = effectiveVodKickoffOffsetSec + sampleMatchRelSec;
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

      const lateFrameSec = Math.max(
        effectiveVodKickoffOffsetSec,
        effectiveVodKickoffOffsetSec + matchDurationSec - 15,
      );
      const lateFrame =
        this.configService.get('TEAM_COLOR_AGENT_ENABLED') &&
        lateFrameSec !== sampleSec
          ? await this.contentAnalysis.grabVodFrame(watchUrl, lateFrameSec)
          : null;

      const kitColorSummary = await this.teamColorAgent.summarizeForRoomFrames(
        {
          player1KitColor: roomRow.player1KitColor ?? null,
          player2KitColor: roomRow.player2KitColor ?? null,
          declaredPlayer1Side: roomRow.player1Side ?? null,
        },
        [midFrame, lateFrame].filter((b): b is Buffer => Boolean(b)),
      );

      const agentOutcome = await this.vodScoreAgent.extractFinalScore(
        watchUrl,
        matchDurationSec,
        effectiveVodKickoffOffsetSec,
        scoreOcrContext,
      );
      const agentResult = agentOutcome.scores;

      const minAgentConf = this.configService.get(
        'VOD_SCORE_AGENT_MIN_CONFIDENCE',
      );
      const finalHudFromAgent =
        agentResult &&
        agentResult.confidence >= minAgentConf &&
        agentResult.reliableForSelection
          ? {
              homeScore: agentResult.homeScore,
              awayScore: agentResult.awayScore,
            }
          : null;

      const hudPick = selectEffectiveFinalHud({
        finalT,
        finalHudFromAgent,
        agentConfidence: agentResult?.confidence ?? null,
        agentReliableForOverride: agentResult?.reliableForSelection ?? false,
        timelineSampleCount: sanitizedTimeline.length,
        monotonicityOk: mono.ok,
        agentConfidenceOverride: this.configService.get(
          'VOD_FINAL_HUD_AGENT_CONFIDENCE_OVERRIDE',
        ),
        timelineLowSampleThreshold: this.configService.get(
          'VOD_FINAL_HUD_TIMELINE_LOW_SAMPLE_THRESHOLD',
        ),
      });
      const { effectiveFinalHud } = hudPick;
      this.logger.log(
        `VOD stream ${stream.id} final HUD=${effectiveFinalHud ? `${effectiveFinalHud.homeScore}-${effectiveFinalHud.awayScore}` : 'none'} timeline=${finalT ? `${finalT.homeScore}-${finalT.awayScore}` : 'none'} agent=${agentResult ? `${agentResult.homeScore}-${agentResult.awayScore}@${agentResult.confidence.toFixed(2)}` : 'none'} reason=${hudPick.reason}`,
      );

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

      const scoreTimelineSamples = [...timeline]
        .sort((a, b) => a.offsetMs - b.offsetMs)
        .map((p) => ({
          matchRelativeSec: Math.round(p.offsetMs / 1000),
          homeScore: p.homeScore,
          awayScore: p.awayScore,
        }));

      const summary = {
        vodKickoffOffsetSec: effectiveVodKickoffOffsetSec,
        vodKickoffOffsetApiSec,
        vodKickoffAnchorSource,
        vodKickoffAnchorScanHitSec: scanHitSec,
        vodKickoffAnchorScanMatchedToken: scanMatchedToken,
        vodKickoffAnchorScanProbesUsed: scanProbesUsed,
        titleMatchVerification,
        titleMatchRoomCode,
        verificationCodeFound: verified,
        verificationCodeFromFrames: verifiedFromFrames,
        verificationCodeFromTitle: verifiedFromTitle,
        /** Total OCR samples before sanitization. */
        timelineRawSampleCount: timeline.length,
        /** Samples used for score derivation (after dropping implausible early reads). */
        timelineSampleCount: sanitizedTimeline.length,
        timelineSanitizedDroppedCount: sanitized.droppedCount,
        timelineSanitizedDropped: sanitized.droppedSamples.slice(0, 10),
        timelineLastSampleHome: finalTRawLast?.homeScore ?? null,
        timelineLastSampleAway: finalTRawLast?.awayScore ?? null,
        /** All OCR reads (including dropped) for admin trace. */
        scoreTimelineSamples,
        monotonicityOk: mono.ok,
        monotonicityViolations: mono.violations.slice(0, 5),
        timelineReliableForSelection: timelineFinal.reliableForSelection,
        timelineFinalSelectionReason: timelineFinal.reason,
        timelineFinalSupportCount: timelineFinal.supportCount,
        timelineFinalDominantShare: timelineFinal.dominantShare,
        timelineFinalConsideredSampleCount: timelineFinal.consideredSampleCount,
        finalHomeScore: effectiveFinalHud?.homeScore ?? null,
        finalAwayScore: effectiveFinalHud?.awayScore ?? null,
        finalHudFromTimeline: finalT != null,
        finalHudFromAgentFallback: finalT == null && finalHudFromAgent != null,
        finalHudSelectionReason: hudPick.reason,
        finalHudTimelineDisagreedWithAgent: hudPick.timelineDisagreedWithAgent,
        finalHudAgentOverrodeTimeline: hudPick.agentOverrodeTimeline,
        ...kitColorSummary,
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
        agentSupportCount: agentResult?.supportCount ?? null,
        agentDominantShare: agentResult?.dominantShare ?? null,
        agentRunnerUpCount: agentResult?.runnerUpCount ?? null,
        agentReliableForSelection: agentResult?.reliableForSelection ?? false,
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
