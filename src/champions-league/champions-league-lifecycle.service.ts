import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { ChampionsLeagueMatchStatus } from '@prisma/client';
import { CronSchedule } from '../common/constants/cron-schedule';

/** Maximum fixture duration in minutes; after this, match is marked COMPLETED by cron. */
const FIXTURE_DURATION_MINUTES = 15;

@Injectable()
export class ChampionsLeagueLifecycleService {
  private readonly logger = new Logger(ChampionsLeagueLifecycleService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every 5 minutes: move Champions League match status by time.
   * - SCHEDULED → IN_PLAY when scheduledDate <= now
   * - IN_PLAY → COMPLETED when scheduledDate + fixture duration <= now
   */
  @Cron(CronSchedule.EVERY_5_MINUTES)
  async updateMatchStatusByTime() {
    const now = new Date();
    this.logger.log(
      `Champions League match lifecycle: running (now=${now.toISOString()})`,
    );

    const windowEnd = new Date(
      now.getTime() - FIXTURE_DURATION_MINUTES * 60 * 1000,
    );

    const candidatesInPlay = await this.prisma.championsLeagueMatch.findMany({
      where: {
        status: ChampionsLeagueMatchStatus.SCHEDULED,
        scheduledDate: { not: null, lte: now },
      },
      select: { id: true, scheduledDate: true },
    });
    if (candidatesInPlay.length > 0) {
      this.logger.log(
        `Champions League match lifecycle: ${candidatesInPlay.length} match(es) due for IN_PLAY, e.g. id=${candidatesInPlay[0].id} scheduledDate=${candidatesInPlay[0].scheduledDate?.toISOString()}`,
      );
    }

    const toInPlay = await this.prisma.championsLeagueMatch.updateMany({
      where: {
        status: ChampionsLeagueMatchStatus.SCHEDULED,
        scheduledDate: { not: null, lte: now },
      },
      data: { status: ChampionsLeagueMatchStatus.IN_PLAY },
    });

    const toCompleted = await this.prisma.championsLeagueMatch.updateMany({
      where: {
        status: ChampionsLeagueMatchStatus.IN_PLAY,
        scheduledDate: { not: null, lte: windowEnd },
      },
      data: { status: ChampionsLeagueMatchStatus.COMPLETED },
    });

    if (toInPlay.count > 0 || toCompleted.count > 0) {
      this.logger.log(
        `Champions League match lifecycle: ${toInPlay.count} → IN_PLAY, ${toCompleted.count} → COMPLETED`,
      );
    }
  }
}
