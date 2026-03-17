import { Injectable, BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { AuditAction, Prisma, WalletTransactionType, WithdrawalStatus } from '@prisma/client';
import { WithdrawalOtpRequestedEvent } from '../common/events';
import { hashOtp, verifyOtp } from '../common/utils/otp.util';

/** Default limits per wallet best practices (cents). */
const DEFAULT_DAILY_LIMIT_UNVERIFIED = 50_000; // $500
const DEFAULT_DAILY_LIMIT_VERIFIED = 300_000; // $3,000
const DEFAULT_SINGLE_MAX = 500_000; // $5,000

@Injectable()
export class WalletService {
  constructor(
    private prisma: PrismaService,
    private eventEmitter: EventEmitter2,
    private config: ConfigService,
  ) {}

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
    return this.prisma.$transaction(async (tx) => {
      return this.deductForLeagueEntryInTx(tx, userId, amountCents, leagueRegistrationId);
    });
  }

  /**
   * Deduct wallet balance for league entry. Use within an external transaction.
   * Call deductForLeagueEntry() for standalone use.
   */
  async deductForLeagueEntryInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    amountCents: number,
    leagueRegistrationId: string,
  ): Promise<{ balanceCents: number }> {
    if (amountCents <= 0) {
      throw new BadRequestException('amountCents must be positive');
    }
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

  private async checkWithdrawalLimits(
    userId: string,
    amountCents: number,
  ): Promise<void> {
    const limits = this.config.withdrawal;
    const { singleMaxCents, dailyLimitUnverifiedCents, dailyLimitVerifiedCents } = limits;

    if (amountCents > singleMaxCents) {
      throw new BadRequestException(
        `Single withdrawal cannot exceed $${(singleMaxCents / 100).toFixed(2)}`,
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerified: true },
    });
    const dailyLimit = user?.emailVerified ? dailyLimitVerifiedCents : dailyLimitUnverifiedCents;

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const sumResult = await this.prisma.withdrawalRequest.aggregate({
      where: {
        userId,
        status: { in: ['PENDING', 'PROCESSING', 'COMPLETED'] },
        createdAt: { gte: since },
      },
      _sum: { amountCents: true },
    });
    const dailySum = sumResult._sum.amountCents ?? 0;
    if (dailySum + amountCents > dailyLimit) {
      const remaining = Math.max(0, dailyLimit - dailySum);
      throw new BadRequestException(
        `Daily withdrawal limit exceeded. You can withdraw up to $${(remaining / 100).toFixed(2)} more today.`,
      );
    }
  }

  async sendWithdrawalOtp(
    userId: string,
    amountCents: number,
    method: string,
    payoutEmail: string,
  ): Promise<void> {
    if (amountCents < 100) {
      throw new BadRequestException('amountCents must be at least 100 (e.g. $1)');
    }
    await this.checkWithdrawalLimits(userId, amountCents);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (!user?.email) {
      throw new BadRequestException('Account email is required to send verification code');
    }
    const wallet = await this.prisma.userWallet.findUnique({ where: { userId } });
    const current = wallet?.balanceCents ?? 0;
    if (current < amountCents) {
      throw new BadRequestException('Insufficient wallet balance');
    }
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const codeHash = await hashOtp(otpCode);

    await this.prisma.$transaction(async (tx) => {
      await tx.otp.updateMany({
        where: {
          userId,
          type: 'WITHDRAWAL_CONFIRMATION',
          used: false,
        },
        data: { used: true },
      });
      await tx.otp.create({
        data: {
          userId,
          email: user.email,
          code: codeHash,
          type: 'WITHDRAWAL_CONFIRMATION',
          metadata: {
            amountCents,
            method: method.trim(),
            payoutEmail: payoutEmail.trim(),
          } as Prisma.InputJsonValue,
          expiresAt,
        },
      });
    });

    this.eventEmitter.emit(
      'withdrawal.otp.requested',
      new WithdrawalOtpRequestedEvent(user.email, otpCode),
    );
  }

  async confirmWithdrawalWithOtp(userId: string, otp: string): Promise<{ id: string; message: string }> {
    const otpRecords = await this.prisma.otp.findMany({
      where: {
        userId,
        type: 'WITHDRAWAL_CONFIRMATION',
        used: false,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    let otpRecord: (typeof otpRecords)[0] | null = null;
    for (const r of otpRecords) {
      if (await verifyOtp(otp, r.code)) {
        otpRecord = r;
        break;
      }
    }
    if (!otpRecord) {
      throw new BadRequestException('Invalid or expired code');
    }
    const metadata = otpRecord.metadata as { amountCents?: number; method?: string; payoutEmail?: string } | null;
    if (!metadata?.amountCents || typeof metadata.amountCents !== 'number' || metadata.amountCents < 100) {
      throw new BadRequestException('Invalid withdrawal data');
    }
    const method = typeof metadata.method === 'string' ? metadata.method.trim() : '';
    const payoutEmail = typeof metadata.payoutEmail === 'string' ? metadata.payoutEmail.trim() : '';
    if (!method || !payoutEmail) {
      throw new BadRequestException('Invalid withdrawal data');
    }
    const amountCents = metadata.amountCents;
    await this.checkWithdrawalLimits(userId, amountCents);

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.otp.update({
        where: { id: otpRecord.id },
        data: { used: true },
      });
      const wallet = await tx.userWallet.findUnique({ where: { userId } });
      const current = wallet?.balanceCents ?? 0;
      if (current < amountCents) {
        throw new BadRequestException('Insufficient wallet balance');
      }
      const request = await tx.withdrawalRequest.create({
        data: {
          userId,
          amountCents,
          method,
          payoutEmail,
          status: 'PENDING',
        },
      });
      const balanceAfter = current - amountCents;
      await tx.userWallet.upsert({
        where: { userId },
        create: { userId, balanceCents: balanceAfter },
        update: { balanceCents: balanceAfter },
      });
      const txRecord = await tx.walletTransaction.create({
        data: {
          userId,
          amountCents: -amountCents,
          type: 'WITHDRAWAL',
          referenceType: 'WithdrawalRequest',
          referenceId: request.id,
          balanceCentsAfter: balanceAfter,
          metadata: { method: request.method, payoutEmail: request.payoutEmail } as Prisma.InputJsonValue,
        },
      });
      await tx.withdrawalRequest.update({
        where: { id: request.id },
        data: { transactionId: txRecord.id },
      });
      return { id: request.id, message: 'Withdrawal request submitted' };
    });
    return result;
  }

  async requestWithdrawal(
    userId: string,
    amountCents: number,
    method: string,
    payoutEmail: string,
  ): Promise<{ id: string; message: string }> {
    if (amountCents < 100) {
      throw new BadRequestException('amountCents must be at least 100 (e.g. $1)');
    }
    const result = await this.prisma.$transaction(async (tx) => {
      const wallet = await tx.userWallet.findUnique({ where: { userId } });
      const current = wallet?.balanceCents ?? 0;
      if (current < amountCents) {
        throw new BadRequestException('Insufficient wallet balance');
      }
      const request = await tx.withdrawalRequest.create({
        data: {
          userId,
          amountCents,
          method: method.trim(),
          payoutEmail: payoutEmail.trim(),
          status: 'PENDING',
        },
      });
      const balanceAfter = current - amountCents;
      await tx.userWallet.upsert({
        where: { userId },
        create: { userId, balanceCents: balanceAfter },
        update: { balanceCents: balanceAfter },
      });
      const txRecord = await tx.walletTransaction.create({
        data: {
          userId,
          amountCents: -amountCents,
          type: 'WITHDRAWAL',
          referenceType: 'WithdrawalRequest',
          referenceId: request.id,
          balanceCentsAfter: balanceAfter,
          metadata: { method: request.method, payoutEmail: request.payoutEmail } as Prisma.InputJsonValue,
        },
      });
      await tx.withdrawalRequest.update({
        where: { id: request.id },
        data: { transactionId: txRecord.id },
      });
      return { id: request.id, message: 'Withdrawal request submitted' };
    });
    return result;
  }

  async getWithdrawalRequestsForUser(userId: string) {
    return this.prisma.withdrawalRequest.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getWithdrawalRequestsForAdmin(options: {
    status?: WithdrawalStatus;
    userId?: string;
    limit?: number;
    offset?: number;
  }) {
    const limit = Math.min(options.limit ?? 50, 100);
    const offset = Math.max(0, options.offset ?? 0);
    const where: Prisma.WithdrawalRequestWhereInput = {};
    if (options.status) {
      where.status = options.status;
    }
    if (options.userId?.trim()) {
      const search = options.userId.trim();
      const matchingUsers = await this.prisma.user.findMany({
        where: {
          OR: [
            { id: search },
            { email: { contains: search, mode: 'insensitive' } },
            { profile: { displayName: { contains: search, mode: 'insensitive' } } },
          ],
        },
        select: { id: true },
      });
      const userIds = matchingUsers.map((u) => u.id);
      where.userId = userIds.length > 0 ? { in: userIds } : { in: [] };
    }
    const [items, total] = await Promise.all([
      this.prisma.withdrawalRequest.findMany({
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
      this.prisma.withdrawalRequest.count({ where }),
    ]);
    return { items, total };
  }

  async updateWithdrawalStatus(
    id: string,
    status: WithdrawalStatus,
    adminId: string,
    rejectionReason?: string,
  ): Promise<{ userId: string; amountCents: number; rejectionReason?: string } | null> {
    const request = await this.prisma.withdrawalRequest.findUnique({
      where: { id },
    });
    if (!request) {
      throw new BadRequestException('Withdrawal request not found');
    }
    const allowedFrom = ['PENDING', 'PROCESSING'];
    if (!allowedFrom.includes(request.status)) {
      throw new BadRequestException(
        `Cannot update status; request is already ${request.status}`,
      );
    }
    if (status === 'REJECTED') {
      await this.prisma.$transaction(async (tx) => {
        const wallet = await tx.userWallet.findUnique({
          where: { userId: request.userId },
        });
        const current = wallet?.balanceCents ?? 0;
        const balanceAfter = current + request.amountCents;
        await tx.userWallet.upsert({
          where: { userId: request.userId },
          create: { userId: request.userId, balanceCents: balanceAfter },
          update: { balanceCents: balanceAfter },
        });
        await tx.walletTransaction.create({
          data: {
            userId: request.userId,
            amountCents: request.amountCents,
            type: 'REFUND',
            referenceType: 'WithdrawalRequest',
            referenceId: request.id,
            balanceCentsAfter: balanceAfter,
            metadata: { reason: 'Withdrawal rejected' } as Prisma.InputJsonValue,
          },
        });
        await tx.withdrawalRequest.update({
          where: { id },
          data: {
            status: 'REJECTED',
            rejectionReason: rejectionReason?.trim() || null,
            processedAt: new Date(),
            processedBy: adminId,
          },
        });
      });
    } else {
      await this.prisma.withdrawalRequest.update({
        where: { id },
        data: {
          status,
          processedAt: new Date(),
          processedBy: adminId,
        },
      });
    }
    if (status === 'COMPLETED' || status === 'REJECTED') {
      return {
        userId: request.userId,
        amountCents: request.amountCents,
        rejectionReason: status === 'REJECTED' ? rejectionReason?.trim() : undefined,
      };
    }
    return null;
  }
}
