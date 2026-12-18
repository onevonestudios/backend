import { BadRequestException, Injectable } from '@nestjs/common';
import { AuditAction, Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import {
  DEFAULT_MOBILE_PLAY_CONFIG,
  MobilePlayConfigValues,
  validatePrizeCoins,
} from './fc-mobile.helpers';

const CONFIG_ID = 'default';

@Injectable()
export class FcMobileConfigService {
  constructor(private readonly prisma: PrismaService) {}

  async get(): Promise<MobilePlayConfigValues> {
    const row = await this.prisma.mobilePlayConfig.upsert({
      where: { id: CONFIG_ID },
      create: {
        id: CONFIG_ID,
        ...DEFAULT_MOBILE_PLAY_CONFIG,
        dailyPrizeCoins: [...DEFAULT_MOBILE_PLAY_CONFIG.dailyPrizeCoins],
        monthlyPrizeCoins: [...DEFAULT_MOBILE_PLAY_CONFIG.monthlyPrizeCoins],
      },
      update: {},
    });
    return {
      dayPassCoins: row.dayPassCoins,
      dailyPrizeCoins: row.dailyPrizeCoins,
      monthlyPrizeCoins: row.monthlyPrizeCoins,
      monthlyMinPassDays: row.monthlyMinPassDays,
      closeGraceHours: row.closeGraceHours,
    };
  }

  async update(
    actorId: string,
    patch: Partial<MobilePlayConfigValues>,
  ): Promise<MobilePlayConfigValues> {
    const current = await this.get();
    const next = { ...current, ...patch };
    try {
      validatePrizeCoins(next.dailyPrizeCoins, 'Daily prizes');
      validatePrizeCoins(next.monthlyPrizeCoins, 'Monthly prizes');
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    if (
      !Number.isInteger(next.monthlyMinPassDays) ||
      next.monthlyMinPassDays < 1 ||
      next.monthlyMinPassDays > 31
    ) {
      throw new BadRequestException(
        'Monthly pass days must be a whole number from 1 to 31',
      );
    }
    await this.prisma.$transaction([
      this.prisma.mobilePlayConfig.update({
        where: { id: CONFIG_ID },
        data: next,
      }),
      this.prisma.auditLog.create({
        data: {
          actorId,
          action: AuditAction.FC_MOBILE_CONFIG_UPDATED,
          entityType: 'MobilePlayConfig',
          entityId: CONFIG_ID,
          details: { before: current, after: next } as Prisma.InputJsonValue,
        },
      }),
    ]);
    return next;
  }
}
