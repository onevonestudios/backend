import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { LeaguesService } from './leagues.service';
import { LeagueStatus } from '@prisma/client';

@Injectable()
export class LeagueLifecycleService {
  private readonly logger = new Logger(LeagueLifecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly leaguesService: LeaguesService,
  ) {}

  /**
   * Close registration for leagues whose registrationEndDate has passed.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async closeRegistrationByDate() {
    const now = new Date();

    const leagues = await this.prisma.league.findMany({
      where: {
        status: LeagueStatus.REGISTRATION_OPEN,
        registrationEndDate: {
          not: null,
          lte: now,
        },
      },
    });

    for (const league of leagues) {
      try {
        await this.leaguesService.updateLeagueStatus(league.id, LeagueStatus.REGISTRATION_CLOSED);
        this.logger.log(`League ${league.id} (${league.name}): registration closed by date`);
      } catch (error) {
        this.logger.warn(`Failed to close registration for league ${league.id}: ${error?.message}`);
      }
    }
  }

  /**
   * For leagues whose seasonStartDate has passed and status is REGISTRATION_CLOSED,
   * generate fixtures (if none exist) and set league + season to IN_PROGRESS.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async startSeasonAndGenerateFixtures() {
    const now = new Date();

    const leagues = await this.prisma.league.findMany({
      where: {
        status: LeagueStatus.REGISTRATION_CLOSED,
        seasonStartDate: { lte: now },
      },
      include: {
        leagueSeasons: {
          orderBy: { startDate: 'desc' },
          take: 1,
        },
      },
    });

    for (const league of leagues) {
      const season = league.leagueSeasons[0];
      if (!season) {
        continue;
      }

      const matchCount = await this.prisma.match.count({
        where: { leagueId: league.id, seasonId: season.id },
      });
      if (matchCount > 0) {
        await this.leaguesService.updateLeagueStatus(league.id, LeagueStatus.IN_PROGRESS);
        this.logger.log(`League ${league.id} (${league.name}): set to IN_PROGRESS (fixtures already existed)`);
        continue;
      }

      try {
        await this.leaguesService.generateFixtures(league.id);
        await this.leaguesService.updateLeagueStatus(league.id, LeagueStatus.IN_PROGRESS);
        this.logger.log(`League ${league.id} (${league.name}): fixtures generated and season started`);
      } catch (error) {
        this.logger.warn(`Failed to start season for league ${league.id}: ${error?.message}`);
      }
    }
  }

  /**
   * Set leagues to COMPLETED when seasonEndDate has passed (status is IN_PROGRESS).
   */
  @Cron('*/20 * * * *')
  async completeLeaguesAfterSeasonEnd() {
    const now = new Date();

    const leagues = await this.prisma.league.findMany({
      where: {
        status: LeagueStatus.IN_PROGRESS,
        seasonEndDate: { lt: now },
      },
    });

    for (const league of leagues) {
      try {
        await this.leaguesService.updateLeagueStatus(league.id, LeagueStatus.COMPLETED);
        this.logger.log(`League ${league.id} (${league.name}): set to COMPLETED (season end date passed)`);
      } catch (error) {
        this.logger.warn(`Failed to complete league ${league.id}: ${error?.message}`);
      }
    }
  }
}
