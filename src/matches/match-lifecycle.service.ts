import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { MatchStatus } from '@prisma/client';
import { CronSchedule } from '../common/constants/cron-schedule';

/** Maximum fixture duration in minutes; after this, match is marked COMPLETED by cron. */
const FIXTURE_DURATION_MINUTES = 8;

@Injectable()
export class MatchLifecycleService {
  private readonly logger = new Logger(MatchLifecycleService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every minute: move match status by time.
   * - SCHEDULED → IN_PROGRESS when scheduledDate <= now
   * - IN_PROGRESS → COMPLETED when scheduledDate + fixture duration <= now
   */
  @Cron(CronSchedule.EVERY_MINUTE)
  async updateMatchStatusByTime() {
    const now = new Date();
    const windowEnd = new Date(now.getTime() - FIXTURE_DURATION_MINUTES * 60 * 1000);

    const toLive = await this.prisma.match.updateMany({
      where: {
        status: MatchStatus.SCHEDULED,
        scheduledDate: { lte: now },
      },
      data: { status: MatchStatus.IN_PROGRESS },
    });

    const toCompleted = await this.prisma.match.updateMany({
      where: {
        status: MatchStatus.IN_PROGRESS,
        scheduledDate: { lte: windowEnd },
      },
      data: { status: MatchStatus.COMPLETED },
    });

    if (toLive.count > 0 || toCompleted.count > 0) {
      this.logger.log(
        `Match lifecycle: ${toLive.count} → IN_PROGRESS, ${toCompleted.count} → COMPLETED`,
      );
    }
  }
}
