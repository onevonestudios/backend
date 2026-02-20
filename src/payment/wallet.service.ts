import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { Prisma, WalletTransactionType } from '@prisma/client';

@Injectable()
export class WalletService {
  constructor(private prisma: PrismaService) {}

  async getOrCreateWallet(userId: string) {
    let wallet = await this.prisma.userWallet.findUnique({
      where: { userId },
    });
    if (!wallet) {
      wallet = await this.prisma.userWallet.create({
        data: { userId, balanceCents: 0 },
      });
    }
    return wallet;
  }

  async getBalance(userId: string): Promise<number> {
    const wallet = await this.getOrCreateWallet(userId);
    return wallet.balanceCents;
  }

  async addFunds(
    userId: string,
    amountCents: number,
    type: WalletTransactionType,
    referenceType?: string,
    referenceId?: string,
    metadata?: Record<string, unknown>,
  ): Promise<{ balanceCents: number }> {
    if (amountCents <= 0) {
      throw new BadRequestException('amountCents must be positive');
    }
    return this.prisma.$transaction(async (tx) => {
      const wallet = await tx.userWallet.upsert({
        where: { userId },
        create: { userId, balanceCents: amountCents },
        update: { balanceCents: { increment: amountCents } },
      });
      const balanceAfter = wallet.balanceCents;
      await tx.walletTransaction.create({
        data: {
          userId,
          amountCents,
          type,
          referenceType: referenceType ?? undefined,
          referenceId: referenceId ?? undefined,
          balanceCentsAfter: balanceAfter,
          metadata: (metadata ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
      return { balanceCents: balanceAfter };
    });
  }

  async deductForLeagueEntry(
    userId: string,
    amountCents: number,
    leagueRegistrationId: string,
  ): Promise<{ balanceCents: number }> {
    if (amountCents <= 0) {
      throw new BadRequestException('amountCents must be positive');
    }
    return this.prisma.$transaction(async (tx) => {
      const wallet = await tx.userWallet.findUnique({
        where: { userId },
      });
      const current = wallet?.balanceCents ?? 0;
      if (current < amountCents) {
        throw new BadRequestException('Insufficient wallet balance');
      }
      const balanceAfter = current - amountCents;
      await tx.userWallet.upsert({
        where: { userId },
        create: { userId, balanceCents: balanceAfter },
        update: { balanceCents: balanceAfter },
      });
      await tx.walletTransaction.create({
        data: {
          userId,
          amountCents: -amountCents,
          type: 'LEAGUE_ENTRY',
          referenceType: 'LeagueRegistration',
          referenceId: leagueRegistrationId,
          balanceCentsAfter: balanceAfter,
        },
      });
      return { balanceCents: balanceAfter };
    });
  }

  async getTransactions(
    userId: string,
    options: { limit?: number; offset?: number } = {},
  ) {
    const { limit = 50, offset = 0 } = options;
    const [items, total] = await Promise.all([
      this.prisma.walletTransaction.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.walletTransaction.count({ where: { userId } }),
    ]);
    return { items, total };
  }

  async resetAllWallets(): Promise<{ updatedCount: number }> {
    const result = await this.prisma.userWallet.updateMany({
      data: { balanceCents: 0 },
    });
    return { updatedCount: result.count };
  }
}
