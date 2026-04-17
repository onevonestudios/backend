import { Injectable, Logger } from '@nestjs/common';
import {
  ContentAnalysisStatus,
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

  /**
   * Upsert a pending job for the room (one row per room).
   * @param force - When true, enqueue even if VOD_ANALYSIS_ENABLED is off (admin retries).
   */
  async enqueueForRoom(
    matchRoomId: string,
    options?: { force?: boolean; targetPlayerId?: string | null },
  ): Promise<{ ok: boolean; reason?: string }> {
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
