import { Injectable } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { PrismaService } from '../database/prisma.service';
import {
  ContentAnalysisStatus,
  ProofValidationStatus,
  StreamPlatform,
  VodAnalysisJobStatus,
} from '@prisma/client';

/**
 * Defers match finalization (AUTO_APPROVE, soft-flag expiry) until Twitch/YouTube VOD
 * jobs and per-stream content analysis have settled for VALID rows — unless a **fallback**
 * triggers (minutes since match end, or max completed VOD job runs with streams still stuck),
 * so players can use manual submit / confirm instead of staying blocked indefinitely.
 */
@Injectable()
export class VodPipelineGateService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * When true, callers should not create/update CONFIRMED MatchResult for this room yet.
   */
  async shouldDeferMatchFinalization(matchRoomId: string): Promise<boolean> {
    const streamCount = await this.prisma.matchStream.count({
      where: { matchRoomId },
    });
    if (streamCount === 0) {
      return false;
    }

    const envOn = this.configService.get('VOD_ANALYSIS_ENABLED');
    const effectiveVod = envOn || streamCount > 0;
    if (!effectiveVod) {
      return false;
    }

    const vodJobs = this.prisma.vodAnalysisJob;
    if (!vodJobs) {
      return false;
    }

    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: { matchEndedAt: true },
    });
    if (!room?.matchEndedAt) {
      return false;
    }

    const fallbackAfterMin = this.configService.get(
      'VOD_PIPELINE_FALLBACK_AFTER_MINUTES',
    );
    const msSinceEnd = Date.now() - room.matchEndedAt.getTime();
    const pastFallbackTime = msSinceEnd > fallbackAfterMin * 60_000;

    const job = await vodJobs.findUnique({
      where: { matchRoomId },
      select: { status: true, attempts: true },
    });

    /** No job yet — VOD not enqueued (e.g. until dispute/expiry/both proofs); do not block finalization. */
    if (!job) {
      return false;
    }

    const maxCompletedRuns = this.configService.get(
      'VOD_PIPELINE_FALLBACK_MAX_COMPLETED_JOB_RUNS',
    );
    const exhaustedCompletedRuns =
      (job.status === VodAnalysisJobStatus.COMPLETED ||
        job.status === VodAnalysisJobStatus.FAILED) &&
      job.attempts >= maxCompletedRuns;

    if (
      job.status === VodAnalysisJobStatus.PENDING ||
      job.status === VodAnalysisJobStatus.PROCESSING
    ) {
      if (pastFallbackTime) {
        return false;
      }
      return true;
    }

    const pendingUrlValidation = await this.prisma.matchStream.count({
      where: {
        matchRoomId,
        platform: { in: [StreamPlatform.TWITCH, StreamPlatform.YOUTUBE] },
        validationStatus: ProofValidationStatus.PENDING,
      },
    });

    if (pendingUrlValidation > 0) {
      if (pastFallbackTime || exhaustedCompletedRuns) {
        return false;
      }
      return true;
    }

    const unsettled = await this.prisma.matchStream.count({
      where: {
        matchRoomId,
        validationStatus: ProofValidationStatus.VALID,
        platform: { in: [StreamPlatform.TWITCH, StreamPlatform.YOUTUBE] },
        contentAnalysisStatus: {
          in: [ContentAnalysisStatus.PENDING, ContentAnalysisStatus.RUNNING],
        },
      },
    });

    if (unsettled === 0) {
      return false;
    }

    if (pastFallbackTime || exhaustedCompletedRuns) {
      return false;
    }

    return true;
  }
}
