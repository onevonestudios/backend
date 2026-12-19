import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Cron, CronExpression } from '@nestjs/schedule';
import { MatchRoomEndedEvent } from '../common/events';
import {
  ContentAnalysisStatus,
  Prisma,
  StreamPlatform,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';

export const VOD_FORCE_REANALYZE_SENTINEL = '__FORCE_REANALYZE__';

@Injectable()
export class VodAnalysisQueueService {
  private readonly logger = new Logger(VodAnalysisQueueService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  @OnEvent('match.room.ended')
  async onMatchEnded({ matchRoomId }: MatchRoomEndedEvent) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: { mobileStreamEvidence: true, matchEndedAt: true },
    });
    if (room?.mobileStreamEvidence != null && room.matchEndedAt) {
      await this.queueMobileReview(matchRoomId);
    }
  }

  private async queueMobileReview(matchRoomId: string) {
    await this.prisma.$transaction([
      this.prisma.matchReview.upsert({
        where: { matchRoomId },
        create: { matchRoomId, reason: 'MOBILE_PILOT: VOD_PENDING' },
        update: { autoApproveAt: null },
      }),
      this.prisma.vodAnalysisJob.upsert({
        where: { matchRoomId },
        create: { matchRoomId, status: 'PENDING' },
        update: {},
      }),
    ]);
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async recoverMobileReviews() {
    const pilot = {
      mobileStreamEvidence: { not: Prisma.DbNull },
      matchEndedAt: { not: null },
      status: { not: 'COMPLETED' as const },
    };
    const missing = await this.prisma.matchRoom.findMany({
      where: { ...pilot, vodAnalysisJobs: { none: {} } },
      select: { id: true },
      take: 25,
    });
    for (const { id } of missing) await this.queueMobileReview(id);

    const cooldown = this.configService.get('VOD_STALE_REANALYSIS_COOLDOWN_MINUTES');
    const runs = this.configService.get('VOD_STALE_REANALYSIS_MAX_JOB_RUNS');
    const window = this.configService.get('VOD_PIPELINE_FALLBACK_AFTER_MINUTES');
    // A crashed worker must not leave admins permanently blocked at PROCESSING.
    await this.prisma.vodAnalysisJob.updateMany({
      where: {
        matchRoom: pilot,
        status: 'PROCESSING',
        lockedAt: { lt: new Date(Date.now() - Math.max(window, 30) * 60_000) },
      },
      data: { status: 'FAILED', lastError: 'Mobile VOD worker timed out', lockedAt: null },
    });
    await this.prisma.vodAnalysisJob.updateMany({
      where: {
        matchRoom: { ...pilot, matchEndedAt: { gte: new Date(Date.now() - window * 60_000) } },
        status: 'FAILED',
        attempts: { lt: runs },
        updatedAt: { lte: new Date(Date.now() - cooldown * 60_000) },
      },
      data: { status: 'PENDING', lockedAt: null },
    });
  }

  /**
   * Upsert a pending job for the room (one row per room).
   * @param force - When true, enqueue even if VOD_ANALYSIS_ENABLED is off (admin retries).
   */
  async enqueueForRoom(
    matchRoomId: string,
    options?: { force?: boolean; targetPlayerId?: string | null },
  ): Promise<{ ok: boolean; reason?: string }> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: { mobileStreamEvidence: true, matchEndedAt: true },
    });
    if (room?.mobileStreamEvidence != null) {
      if (!room.matchEndedAt) return { ok: false, reason: 'Match not ended' };
      await this.queueMobileReview(matchRoomId);
      if (options?.force) {
        // Never reset a worker's lock or drop the other broadcaster on a targeted rerun.
        await this.prisma.vodAnalysisJob.updateMany({
          where: { matchRoomId, status: { in: ['COMPLETED', 'FAILED'] } },
          data: { status: 'PENDING', lockedAt: null, targetPlayerId: null, lastError: null },
        });
      }
      return { ok: true };
    }
    const envOn = this.configService.get('VOD_ANALYSIS_ENABLED');
    const streamCount = await this.prisma.matchStream.count({
      where: { matchRoomId },
    });
    /** Allow queue when env is off but the room has streams (stream-path match). */
    if (!options?.force && !envOn && streamCount === 0) {
      return {
        ok: false,
        reason:
          'VOD_ANALYSIS_ENABLED is off and room has no streams (use force for admin enqueue)',
      };
    }
    const jobs = this.prisma.vodAnalysisJob;
    if (!jobs) {
      const reason =
        'Prisma client missing vodAnalysisJob; run `yarn prisma generate` (Node >= 18).';
      this.logger.warn(reason);
      return { ok: false, reason };
    }
    await jobs.upsert({
      where: { matchRoomId },
      create: {
        matchRoomId,
        status: 'PENDING',
        targetPlayerId: options?.targetPlayerId ?? null,
      },
      update: {
        status: 'PENDING',
        lastError: options?.force ? VOD_FORCE_REANALYZE_SENTINEL : null,
        lockedAt: null,
        targetPlayerId: options?.targetPlayerId ?? null,
      },
    });
    this.logger.log(`Enqueued VOD analysis for room ${matchRoomId}`);
    return { ok: true };
  }

  /**
   * When scores are mutually agreed or an admin finalizes the result, pending VOD work
   * should not leave jobs/streams looking "in progress" in UI.
   */
  async skipVodForResolvedScores(
    matchRoomId: string,
    reason: string,
  ): Promise<void> {
    const jobs = this.prisma.vodAnalysisJob;
    if (jobs) {
      const jobRes = await jobs.updateMany({
        where: {
          matchRoomId,
          status: { in: ['PENDING', 'PROCESSING'] },
        },
        data: {
          status: 'COMPLETED',
          lastError: reason.slice(0, 2000),
          lockedAt: null,
        },
      });
      if (jobRes.count > 0) {
        this.logger.log(
          `VOD job cleared for room ${matchRoomId} (${jobRes.count} row(s)): ${reason}`,
        );
      }
    }

    const streamRes = await this.prisma.matchStream.updateMany({
      where: {
        matchRoomId,
        platform: { in: [StreamPlatform.TWITCH, StreamPlatform.YOUTUBE] },
        contentAnalysisStatus: {
          in: [ContentAnalysisStatus.PENDING, ContentAnalysisStatus.RUNNING],
        },
      },
      data: {
        contentAnalysisStatus: ContentAnalysisStatus.SKIPPED,
        contentAnalysisError: reason.slice(0, 2000),
        contentAnalysisAt: new Date(),
      },
    });
    if (streamRes.count > 0) {
      this.logger.log(
        `Marked ${streamRes.count} in-progress stream analysis row(s) SKIPPED for room ${matchRoomId}`,
      );
    }
  }
}
