import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  CoinCompetitionType,
  VasSeasonStatus,
  VasSubscriptionStatus,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { CoinService } from '../coins/coin.service';
import { ConfigService } from '../config/config.service';

@Injectable()
export class VasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly coins: CoinService,
    private readonly config: ConfigService,
  ) {}

  async createSeason(data: {
    name: string;
    dailyEntryCoins: number;
    grandPrizeCoins: number;
    qualifierDays?: number;
    pack?: 'OPEN' | 'FC';
    prizeFirstCoins?: number;
    prizeSecondCoins?: number;
    prizeThirdCoins?: number;
    startDate: Date;
    endDate: Date;
  }) {
    const season = await this.prisma.vasSeason.create({
      data: {
        name: data.name,
        pack: data.pack ?? 'OPEN',
        dailyEntryCoins: data.dailyEntryCoins,
        grandPrizeCoins: data.grandPrizeCoins,
        prizeFirstCoins: data.prizeFirstCoins ?? 0,
        prizeSecondCoins: data.prizeSecondCoins ?? 0,
        prizeThirdCoins: data.prizeThirdCoins ?? 0,
        qualifierDays: data.qualifierDays ?? 7,
        startDate: data.startDate,
        endDate: data.endDate,
        status: VasSeasonStatus.OPEN,
      },
    });
    if (data.grandPrizeCoins > 0) {
      await this.coins.ensurePrizeCovered(
        { competitionType: CoinCompetitionType.VAS_SEASON, competitionId: season.id },
        data.grandPrizeCoins,
      );
    }
    return season;
  }

  async listSeasons() {
    return this.prisma.vasSeason.findMany({ orderBy: { startDate: 'desc' } });
  }

  async subscribe(userId: string, vasSeasonId: string, msisdn?: string) {
    const season = await this.prisma.vasSeason.findUnique({ where: { id: vasSeasonId } });
    if (!season || season.status !== VasSeasonStatus.OPEN) {
      throw new BadRequestException('VAS season is not open');
    }
    return this.prisma.vasSubscription.upsert({
      where: { userId_vasSeasonId: { userId, vasSeasonId } },
      create: {
        userId,
        vasSeasonId,
        msisdn,
        status: VasSubscriptionStatus.PENDING_CONFIRMATION,
      },
      update: {
        msisdn,
        status: VasSubscriptionStatus.PENDING_CONFIRMATION,
        stoppedAt: null,
      },
    });
  }

  async confirmDoubleOptIn(userId: string, vasSeasonId: string) {
    const sub = await this.prisma.vasSubscription.findUnique({
      where: { userId_vasSeasonId: { userId, vasSeasonId } },
    });
    if (!sub) {
      throw new NotFoundException('Subscription not found');
    }
    return this.prisma.vasSubscription.update({
      where: { id: sub.id },
      data: {
        status: VasSubscriptionStatus.ACTIVE,
        confirmedAt: new Date(),
      },
    });
  }

  async stop(userId: string, vasSeasonId: string) {
    const sub = await this.prisma.vasSubscription.findUnique({
      where: { userId_vasSeasonId: { userId, vasSeasonId } },
    });
    if (!sub) {
      throw new NotFoundException('Subscription not found');
    }
    return this.prisma.vasSubscription.update({
      where: { id: sub.id },
      data: {
        status: VasSubscriptionStatus.STOPPED,
        stoppedAt: new Date(),
      },
    });
  }

  /**
   * Aggregator confirmation: mint the net share, then debit the daily entry if the mint covers it.
   */
  async confirmCharge(params: {
    secret: string;
    userId: string;
    vasSeasonId: string;
    billedKobo: number;
    netShareKobo: number;
    aggregatorRef: string;
    day: Date;
  }) {
    const expected = this.config.get('VAS_AGGREGATOR_SECRET');
    if (expected && params.secret !== expected) {
      throw new UnauthorizedException('Invalid aggregator secret');
    }
    const sub = await this.prisma.vasSubscription.findUnique({
      where: { userId_vasSeasonId: { userId: params.userId, vasSeasonId: params.vasSeasonId } },
      include: { season: true },
    });
    if (!sub || sub.status !== VasSubscriptionStatus.ACTIVE) {
      throw new BadRequestException('No active VAS subscription');
    }

    const existing = await this.prisma.vasCharge.findUnique({
      where: { aggregatorRef: params.aggregatorRef },
    });
    if (existing) {
      return existing;
    }

    const mintedCoins = this.coins.coinsFromSettledKobo(params.netShareKobo);
    const day = new Date(Date.UTC(
      params.day.getUTCFullYear(),
      params.day.getUTCMonth(),
      params.day.getUTCDate(),
    ));

    return this.prisma.$transaction(async (tx) => {
      if (mintedCoins > 0) {
        await this.coins.mint(
          params.userId,
          mintedCoins,
          {
            referenceType: 'VasCharge',
            referenceId: params.aggregatorRef,
            metadata: { billedKobo: params.billedKobo, netShareKobo: params.netShareKobo },
          },
          tx,
        );
      }

      let entryDebited = false;
      let qualified = false;
      const daily = sub.season.dailyEntryCoins;
      if (mintedCoins >= daily && daily > 0) {
        await this.coins.debitEntry(
          params.userId,
          daily,
          { competitionType: CoinCompetitionType.VAS_SEASON, competitionId: sub.vasSeasonId },
          { referenceType: 'VasDailyEntry', referenceId: `${sub.id}:${day.toISOString().slice(0, 10)}` },
          tx,
        );
        entryDebited = true;
        qualified = true;
      }

      try {
        return await tx.vasCharge.create({
          data: {
            subscriptionId: sub.id,
            billedKobo: params.billedKobo,
            netShareKobo: params.netShareKobo,
            mintedCoins,
            entryDebited,
            qualified,
            day,
            aggregatorRef: params.aggregatorRef,
          },
        });
      } catch (err) {
        if ((err as { code?: string }).code === 'P2002') {
          return tx.vasCharge.findUniqueOrThrow({ where: { aggregatorRef: params.aggregatorRef } });
        }
        throw err;
      }
    });
  }

  async qualification(vasSeasonId: string) {
    const season = await this.prisma.vasSeason.findUnique({ where: { id: vasSeasonId } });
    if (!season) {
      throw new NotFoundException('VAS season not found');
    }
    const rows = await this.prisma.vasCharge.groupBy({
      by: ['subscriptionId'],
      where: { subscription: { vasSeasonId }, qualified: true },
      _count: { _all: true },
    });
    const qualified = rows
      .filter((r) => r._count._all >= season.qualifierDays)
      .map((r) => ({ subscriptionId: r.subscriptionId, qualifiedDays: r._count._all }));
    return { qualifierDays: season.qualifierDays, qualified };
  }
}
