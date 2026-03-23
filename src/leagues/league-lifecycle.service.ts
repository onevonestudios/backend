import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../database/prisma.service';
import { LeaguesService } from './leagues.service';
import { LeagueStatus, RegistrationStatus } from '@prisma/client';
import { CronSchedule } from '../common/constants/cron-schedule';

@Injectable()
export class LeagueLifecycleService implements OnModuleInit {
  private readonly logger = new Logger(LeagueLifecycleService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly leaguesService: LeaguesService,
  ) {}

  onModuleInit() {
    this.logger.log(
      'LeagueLifecycleService initialized; crons: openRegistration every 30m, closeRegistration every 30m, startSeasonAndGenerateFixtures every 5m, completeLeagues every 20m',
    );
  }

  /**
   * Open registration for DRAFT leagues whose registrationStartDate has arrived.
   */
  @Cron(CronSchedule.EVERY_5_MINUTES)
  async openRegistrationByDate() {
    this.logger.log('Opening registration by date');
    const now = new Date();

    const leagues = await this.prisma.league.findMany({
      where: {
        status: LeagueStatus.DRAFT,
        registrationStartDate: {
          not: null,
          lte: now,
        },
      },
    });

    this.logger.log(
      `Found ${leagues.length} leagues to open registration by date lte ${now.toISOString()}`,
    );

    for (const league of leagues) {
      try {
        await this.leaguesService.updateLeagueStatus(
          league.id,
          LeagueStatus.REGISTRATION_OPEN,
        );
        this.logger.log(
          `League ${league.id} (${league.name}): registration opened by date`,
        );
      } catch (error) {
        this.logger.warn(
          `Failed to open registration for league ${league.id}: ${error?.message}`,
        );
      }
    }
  }

  /**
   * Close registration for leagues whose registrationEndDate has passed.
   */
  @Cron(CronSchedule.EVERY_20_MINUTES)
  async closeRegistrationByDate() {
    this.logger.log('Closing registration by date');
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

    this.logger.log(
      `Found ${leagues.length} leagues to close registration by date lte ${now.toISOString()}`,
    );

    for (const league of leagues) {
      try {
        await this.leaguesService.updateLeagueStatus(
          league.id,
          LeagueStatus.REGISTRATION_CLOSED,
        );
        this.logger.log(
          `League ${league.id} (${league.name}): registration closed by date`,
        );
      } catch (error) {
        this.logger.warn(
          `Failed to close registration for league ${league.id}: ${error?.message}`,
        );
      }
    }
  }

  /**
   * For REGISTRATION_CLOSED leagues: generate fixtures and initial standings when missing
   * (so users can see them ahead of season start). Set league to IN_PROGRESS only when
   * seasonStartDate has passed.
   */
  @Cron(CronSchedule.EVERY_5_MINUTES)
  async startSeasonAndGenerateFixtures() {
    try {
      this.logger.log('Starting season and generating fixtures');
      const now = new Date();

      const leagues = await this.prisma.league.findMany({
        where: { status: LeagueStatus.REGISTRATION_CLOSED },
        include: {
          leagueSeasons: {
            orderBy: { startDate: 'desc' },
            take: 1,
          },
        },
      });

      this.logger.log(
        `Found ${leagues.length} leagues to start season and generate fixtures`,
      );

      for (const league of leagues) {
        const season = league.leagueSeasons[0];
        if (!season) {
          continue;
        }

        const approvedCount = await this.prisma.leagueRegistration.count({
          where: {
            leagueId: league.id,
            status: RegistrationStatus.APPROVED,
          },
        });
        if (approvedCount < 10) {
          try {
            await this.leaguesService.updateLeagueStatus(
              league.id,
              LeagueStatus.CANCELLED,
            );
            this.logger.log(
              `League ${league.id} (${league.name}): set to CANCELLED (fewer than 10 approved players: ${approvedCount})`,
            );
          } catch (error) {
            this.logger.warn(
              `Failed to cancel league ${league.id}: ${error?.message}`,
            );
          }
          continue;
        }

        const matchCount = await this.prisma.match.count({
          where: { leagueId: league.id, seasonId: season.id },
        });

        const needsFixtures = matchCount === 0;
        if (needsFixtures) {
          try {
            await this.leaguesService.generateFixtures(league.id);
            this.logger.log(
              `League ${league.id} (${league.name}): fixtures and standings generated (visible ahead of season)`,
            );
          } catch (error) {
            this.logger.warn(
              `Failed to generate fixtures for league ${league.id}: ${error?.message}`,
            );
            continue;
          }
        }

        const seasonStarted = league.seasonStartDate <= now;
        if (seasonStarted) {
          try {
            await this.leaguesService.updateLeagueStatus(
              league.id,
              LeagueStatus.IN_PROGRESS,
            );
            this.logger.log(
              `League ${league.id} (${league.name}): set to IN_PROGRESS (season start date passed)`,
            );
          } catch (error) {
            this.logger.warn(
              `Failed to start season for league ${league.id}: ${error?.message}`,
            );
          }
        }
      }
    } catch (error) {
      this.logger.warn(
        `startSeasonAndGenerateFixtures failed: ${error?.message}`,
      );
    }
  }

  /**
   * Set leagues to COMPLETED when seasonEndDate has passed (status is IN_PROGRESS).
   */
  @Cron(CronSchedule.EVERY_20_MINUTES)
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
        await this.leaguesService.updateLeagueStatus(
          league.id,
          LeagueStatus.COMPLETED,
        );
        this.logger.log(
          `League ${league.id} (${league.name}): set to COMPLETED (season end date passed)`,
        );
      } catch (error) {
        this.logger.warn(
          `Failed to complete league ${league.id}: ${error?.message}`,
        );
      }
    }
  }
}
