import { Injectable, Logger } from '@nestjs/common';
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
    options?: { force?: boolean },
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
      },
      update: {
        status: 'PENDING',
        lastError: options?.force ? VOD_FORCE_REANALYZE_SENTINEL : null,
        lockedAt: null,
      },
    });
    this.logger.log(`Enqueued VOD analysis for room ${matchRoomId}`);
    return { ok: true };
  }
}
