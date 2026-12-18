import { Injectable, BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { CoinService } from '../coins/coin.service';
import { AuditAction, CoinCompetitionType, Prisma, WalletTransactionType, WithdrawalStatus } from '@prisma/client';
import { WithdrawalOtpRequestedEvent } from '../common/events';
import { hashOtp, verifyOtp } from '../common/utils/otp.util';

@Injectable()
export class WalletService {
  constructor(
    private prisma: PrismaService,
    private eventEmitter: EventEmitter2,
    private config: ConfigService,
    private coins: CoinService,
  ) {}

  async getOrCreateWallet(userId: string) {
    let wallet = await this.prisma.userWallet.findUnique({
      where: { userId },
    });
    if (!wallet) {
      wallet = await this.prisma.userWallet.create({
        data: { userId, balanceCoins: 0 },
      });
    }
    return wallet;
  }

  async getBalance(userId: string): Promise<number> {
    return this.coins.getUserBalance(userId);
  }

  async addFunds(
    userId: string,
    amountCoins: number,
    _type: WalletTransactionType,
    referenceType?: string,
    referenceId?: string,
    metadata?: Record<string, unknown>,
  ): Promise<{ balanceCoins: number }> {
    const result = await this.coins.mint(userId, amountCoins, {
      referenceType,
      referenceId,
      metadata,
    });
    return { balanceCoins: result.balanceCoins };
  }

  async deductForLeagueEntry(
    userId: string,
    amountCoins: number,
    leagueRegistrationId: string,
    leagueId: string,
  ): Promise<{ balanceCoins: number }> {
    return this.prisma.$transaction(async (tx) => {
      return this.deductForLeagueEntryInTx(tx, userId, amountCoins, leagueRegistrationId, leagueId);
    });
  }

  /**
   * Debit user coins into the league escrow. Use within an external transaction.
   */
  async deductForLeagueEntryInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    amountCoins: number,
    leagueRegistrationId: string,
    leagueId: string,
  ): Promise<{ balanceCoins: number }> {
    const result = await this.coins.debitEntry(
      userId,
      amountCoins,
      { competitionType: CoinCompetitionType.LEAGUE, competitionId: leagueId },
      { referenceType: 'LeagueRegistration', referenceId: leagueRegistrationId },
      tx,
    );
    return { balanceCoins: result.balanceCoins };
  }

  async refundLeagueEntry(
    userId: string,
    amountCoins: number,
    leagueRegistrationId: string,
    leagueId: string,
  ): Promise<{ balanceCoins: number }> {
    const result = await this.coins.refundEntry(
      userId,
      amountCoins,
      { competitionType: CoinCompetitionType.LEAGUE, competitionId: leagueId },
      { referenceType: 'LeagueRegistrationRefund', referenceId: leagueRegistrationId },
    );
    return { balanceCoins: result.balanceCoins };
  }

  async adminAdjust(
    userId: string,
    amountCoins: number,
    description: string,
    auditContext?: { actorId: string },
  ): Promise<{ balanceCoins: number; transactionId: string }> {
    if (amountCoins === 0) {
      throw new BadRequestException('amountCoins must not be zero');
    }
    return this.prisma.$transaction(async (tx) => {
      let referenceType: string | undefined;
      let referenceId: string | undefined;
      if (auditContext) {
        const auditLog = await tx.auditLog.create({
          data: {
            actorId: auditContext.actorId,
            action: AuditAction.WALLET_ADJUSTMENT,
            entityType: 'User',
            entityId: userId,
            details: {
              amountCoins,
              description: description.trim(),
            } as Prisma.InputJsonValue,
          },
        });
        referenceType = 'WALLET_ADJUSTMENT';
        referenceId = auditLog.id;
      }
      const result = await this.coins.adjustUser(
        userId,
        amountCoins,
        {
          referenceType,
          referenceId,
          metadata: { description: description.trim() },
        },
        tx,
      );
      const lastTx = await tx.walletTransaction.findFirst({
        where: { userId, type: 'ADJUSTMENT' },
        orderBy: { createdAt: 'desc' },
      });
      return { balanceCoins: result.balanceCoins, transactionId: lastTx?.id ?? referenceId ?? '' };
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
    amountCoins: number,
  ): Promise<void> {
    const limits = this.config.withdrawal;
    const payoutKobo = this.coins.conversionPayoutKobo(amountCoins);

    if (payoutKobo > limits.singleMaxKobo) {
      throw new BadRequestException(
        `Single conversion cannot exceed ₦${(limits.singleMaxKobo / 100).toFixed(0)}`,
      );
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerified: true },
    });
    const dailyLimit = user?.emailVerified ? limits.dailyLimitVerifiedKobo : limits.dailyLimitUnverifiedKobo;

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const sumResult = await this.prisma.withdrawalRequest.aggregate({
      where: {
        userId,
        status: { in: ['PENDING', 'PROCESSING', 'COMPLETED'] },
        createdAt: { gte: since },
      },
      _sum: { payoutKobo: true },
    });
    const dailySum = sumResult._sum.payoutKobo ?? 0;
    if (dailySum + payoutKobo > dailyLimit) {
      const remaining = Math.max(0, dailyLimit - dailySum);
      throw new BadRequestException(
        `Daily conversion limit exceeded. You can convert up to ₦${(remaining / 100).toFixed(0)} more today.`,
      );
    }
  }

  async sendWithdrawalOtp(
    userId: string,
    amountCoins: number,
    method: string,
    payoutEmail: string,
  ): Promise<void> {
    if (amountCoins < 1) {
      throw new BadRequestException('amountCoins must be at least 1');
    }
    await this.checkWithdrawalLimits(userId, amountCoins);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (!user?.email) {
      throw new BadRequestException('Account email is required to send verification code');
    }
    const current = await this.coins.getUserBalance(userId);
    if (current < amountCoins) {
      throw new BadRequestException('Insufficient coin balance');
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
            amountCoins,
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
    const metadata = otpRecord.metadata as { amountCoins?: number; amountCents?: number; method?: string; payoutEmail?: string } | null;
    const amountCoins = metadata?.amountCoins ?? metadata?.amountCents;
    if (!amountCoins || typeof amountCoins !== 'number' || amountCoins < 1) {
      throw new BadRequestException('Invalid conversion data');
    }
    const method = typeof metadata?.method === 'string' ? metadata.method.trim() : '';
    const payoutEmail = typeof metadata?.payoutEmail === 'string' ? metadata.payoutEmail.trim() : '';
    if (!method || !payoutEmail) {
      throw new BadRequestException('Invalid conversion data');
    }
    await this.checkWithdrawalLimits(userId, amountCoins);

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.otp.update({
        where: { id: otpRecord.id },
        data: { used: true },
      });
      const request = await tx.withdrawalRequest.create({
        data: {
          userId,
          amountCoins,
          payoutKobo: this.coins.conversionPayoutKobo(amountCoins),
          method,
          payoutEmail,
          status: 'PENDING',
        },
      });
      const converted = await this.coins.convert(
        userId,
        amountCoins,
        {
          referenceType: 'WithdrawalRequest',
          referenceId: request.id,
          metadata: { method, payoutEmail },
        },
        tx,
      );
      await tx.withdrawalRequest.update({
        where: { id: request.id },
        data: {
          payoutKobo: converted.payoutKobo,
          transactionId: converted.postingId,
        },
      });
      return { id: request.id, message: 'Conversion request submitted' };
    });
    return result;
  }

  async requestWithdrawal(
    _userId: string,
    _amountCoins: number,
    _method: string,
    _payoutEmail: string,
  ): Promise<{ id: string; message: string }> {
    throw new BadRequestException(
      'Legacy withdrawal endpoint is deprecated. Use POST /wallet/withdraw/send-otp and POST /wallet/withdraw/confirm instead.',
    );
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
  ): Promise<{ userId: string; amountCoins: number; payoutKobo: number; rejectionReason?: string } | null> {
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
        await this.coins.refundToUser(
          request.userId,
          request.amountCoins,
          {
            referenceType: 'WithdrawalRequest',
            referenceId: request.id,
            metadata: { reason: 'Conversion rejected' },
          },
          tx,
        );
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
        amountCoins: request.amountCoins,
        payoutKobo: request.payoutKobo,
        rejectionReason: status === 'REJECTED' ? rejectionReason?.trim() : undefined,
      };
    }
    return null;
  }
}
