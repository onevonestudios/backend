import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuditAction, Prisma, WalletTransactionType } from '@prisma/client';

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

  async adminAdjust(
    userId: string,
    amountCents: number,
    description: string,
    auditContext?: { actorId: string },
  ): Promise<{ balanceCents: number; transactionId: string }> {
    if (amountCents === 0) {
      throw new BadRequestException('amountCents must not be zero');
    }
    const metadata = { description: description.trim() } as Prisma.InputJsonValue | undefined;

    return this.prisma.$transaction(async (tx) => {
      const wallet = await tx.userWallet.findUnique({ where: { userId } });
      const current = wallet?.balanceCents ?? 0;
      const balanceAfter = current + amountCents;

      if (balanceAfter < 0) {
        throw new BadRequestException('Insufficient wallet balance for this debit');
      }

      let referenceType: string | null = null;
      let referenceId: string | null = null;

      if (auditContext) {
        const auditLog = await tx.auditLog.create({
          data: {
            actorId: auditContext.actorId,
            action: AuditAction.WALLET_ADJUSTMENT,
            entityType: 'User',
            entityId: userId,
            details: {
              amountCents,
              description: description.trim(),
              balanceCentsAfter: balanceAfter,
            } as Prisma.InputJsonValue,
          },
        });
        referenceType = 'WALLET_ADJUSTMENT';
        referenceId = auditLog.id;
      }

      await tx.userWallet.upsert({
        where: { userId },
        create: { userId, balanceCents: balanceAfter },
        update: { balanceCents: balanceAfter },
      });

      const transaction = await tx.walletTransaction.create({
        data: {
          userId,
          amountCents,
          type: 'ADJUSTMENT',
          referenceType: referenceType ?? undefined,
          referenceId: referenceId ?? undefined,
          balanceCentsAfter: balanceAfter,
          metadata,
        },
      });

      return { balanceCents: balanceAfter, transactionId: transaction.id };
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

  async getAllTransactionsForAdmin(options: {
    userId?: string;
    type?: WalletTransactionType;
    dateFrom?: Date;
    dateTo?: Date;
    limit?: number;
    offset?: number;
  }) {
    const limit = Math.min(options.limit ?? 50, 100);
    const offset = Math.max(0, options.offset ?? 0);
    const where: Prisma.WalletTransactionWhereInput = {};
    const userFilter = options.userId?.trim();
    if (userFilter) {
      const matchingUsers = await this.prisma.user.findMany({
        where: {
          OR: [
            { id: userFilter },
            { email: { contains: userFilter, mode: 'insensitive' } },
            { profile: { displayName: { contains: userFilter, mode: 'insensitive' } } },
          ],
        },
        select: { id: true },
      });
      const userIds = matchingUsers.map((u) => u.id);
      where.userId = userIds.length > 0 ? { in: userIds } : { in: [] };
    }
    if (options.type) {
      where.type = options.type;
    }
    if (options.dateFrom || options.dateTo) {
      where.createdAt = {};
      if (options.dateFrom) {
        where.createdAt.gte = options.dateFrom;
      }
      if (options.dateTo) {
        where.createdAt.lte = options.dateTo;
      }
    }
    const [items, total] = await Promise.all([
      this.prisma.walletTransaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              profile: { select: { displayName: true } },
            },
          },
        },
      }),
      this.prisma.walletTransaction.count({ where }),
    ]);
    return { items, total };
  }
}
