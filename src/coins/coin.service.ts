import {
  BadRequestException,
  Injectable,
} from '@nestjs/common';
import {
  CoinAccountKind,
  CoinCompetitionType,
  CoinPostingType,
  Prisma,
  WalletTransactionType,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import {
  DEFAULT_COIN_PEG_KOBO,
  DEFAULT_CONVERSION_FEE_BPS,
  HOUSE_OWNER_KEY,
  ISSUED_OWNER_KEY,
  escrowOwnerKey,
  userOwnerKey,
} from './coin.constants';

export type CoinTx = Prisma.TransactionClient;

export type CoinCompetitionRef = {
  competitionType: CoinCompetitionType;
  competitionId: string;
};

export type CoinReference = {
  referenceType?: string;
  referenceId?: string;
  metadata?: Record<string, unknown>;
};

@Injectable()
export class CoinService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  get pegKobo(): number {
    const n = Number(this.config.get('COIN_PEG_KOBO') ?? DEFAULT_COIN_PEG_KOBO);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_COIN_PEG_KOBO;
  }

  get conversionFeeBps(): number {
    const n = Number(
      this.config.get('COIN_CONVERSION_FEE_BPS') ?? DEFAULT_CONVERSION_FEE_BPS,
    );
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_CONVERSION_FEE_BPS;
  }

  /** Net settled kobo → coins at the peg. Processor/carrier fees must already be removed. */
  coinsFromSettledKobo(settledKobo: number): number {
    if (!Number.isFinite(settledKobo) || settledKobo <= 0) {
      return 0;
    }
    return Math.floor(settledKobo / this.pegKobo);
  }

  koboFromCoins(coins: number): number {
    return coins * this.pegKobo;
  }

  conversionPayoutKobo(coins: number): number {
    const gross = this.koboFromCoins(coins);
    const fee = Math.floor((gross * this.conversionFeeBps) / 10_000);
    return Math.max(0, gross - fee);
  }

  async getUserBalance(userId: string, tx: CoinTx = this.prisma): Promise<number> {
    const account = await tx.coinAccount.findUnique({
      where: { ownerKey: userOwnerKey(userId) },
    });
    return account?.balanceCoins ?? 0;
  }

  async getEscrowBalance(
    competition: CoinCompetitionRef,
    tx: CoinTx = this.prisma,
  ): Promise<number> {
    const account = await tx.coinAccount.findUnique({
      where: {
        ownerKey: escrowOwnerKey(competition.competitionType, competition.competitionId),
      },
    });
    return account?.balanceCoins ?? 0;
  }

  async mint(
    userId: string,
    coins: number,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ balanceCoins: number; postingId: string }> {
    this.assertPositive(coins, 'coins');
    return this.run(tx, async (client) => {
      if (reference.referenceType && reference.referenceId) {
        const existing = await client.coinPosting.findFirst({
          where: {
            type: CoinPostingType.MINT,
            referenceType: reference.referenceType,
            referenceId: reference.referenceId,
          },
        });
        if (existing) {
          const balanceCoins = await this.getUserBalance(userId, client);
          return { balanceCoins, postingId: existing.id };
        }
      }
      const issued = await this.ensureSystemAccount(client, CoinAccountKind.ISSUED);
      const user = await this.ensureUserAccount(client, userId);
      const posting = await this.transfer(client, {
        type: CoinPostingType.MINT,
        from: issued,
        to: user,
        amount: coins,
        allowNegativeFrom: true,
        reference,
        walletType: WalletTransactionType.MINT,
      });
      return { balanceCoins: posting.toBalanceAfter, postingId: posting.id };
    });
  }

  async debitEntry(
    userId: string,
    coins: number,
    competition: CoinCompetitionRef,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ balanceCoins: number; postingId: string }> {
    this.assertPositive(coins, 'coins');
    return this.run(tx, async (client) => {
      const user = await this.ensureUserAccount(client, userId);
      const escrow = await this.ensureEscrowAccount(client, competition);
      const posting = await this.transfer(client, {
        type: CoinPostingType.ENTRY,
        from: user,
        to: escrow,
        amount: coins,
        reference,
        walletType: WalletTransactionType.ENTRY,
      });
      return { balanceCoins: posting.fromBalanceAfter, postingId: posting.id };
    });
  }

  /** Access fees that fund no prize (e.g. FC Mobile day pass): user → house. */
  async debitToHouse(
    userId: string,
    coins: number,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ balanceCoins: number; postingId: string }> {
    this.assertPositive(coins, 'coins');
    return this.run(tx, async (client) => {
      const user = await this.ensureUserAccount(client, userId);
      const house = await this.ensureSystemAccount(client, CoinAccountKind.HOUSE);
      const posting = await this.transfer(client, {
        type: CoinPostingType.ENTRY,
        from: user,
        to: house,
        amount: coins,
        reference,
        walletType: WalletTransactionType.ENTRY,
      });
      return { balanceCoins: posting.fromBalanceAfter, postingId: posting.id };
    });
  }

  async creditPrize(
    userId: string,
    coins: number,
    competition: CoinCompetitionRef,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ balanceCoins: number; postingId: string }> {
    this.assertPositive(coins, 'coins');
    return this.run(tx, async (client) => {
      const escrow = await this.ensureEscrowAccount(client, competition);
      if (escrow.balanceCoins < coins) {
        throw new BadRequestException('Prize exceeds competition escrow');
      }
      const user = await this.ensureUserAccount(client, userId);
      const posting = await this.transfer(client, {
        type: CoinPostingType.PRIZE,
        from: escrow,
        to: user,
        amount: coins,
        reference,
        walletType: WalletTransactionType.PRIZE,
      });
      return { balanceCoins: posting.toBalanceAfter, postingId: posting.id };
    });
  }

  async releaseSurplus(
    competition: CoinCompetitionRef,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ surplusCoins: number; postingId: string | null }> {
    return this.run(tx, async (client) => {
      const escrow = await this.ensureEscrowAccount(client, competition);
      if (escrow.balanceCoins <= 0) {
        return { surplusCoins: 0, postingId: null };
      }
      const house = await this.ensureSystemAccount(client, CoinAccountKind.HOUSE);
      const posting = await this.transfer(client, {
        type: CoinPostingType.ESCROW_SURPLUS,
        from: escrow,
        to: house,
        amount: escrow.balanceCoins,
        reference,
      });
      return { surplusCoins: posting.amountCoins, postingId: posting.id };
    });
  }

  async prefundEscrow(
    coins: number,
    competition: CoinCompetitionRef,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ escrowCoins: number; postingId: string }> {
    this.assertPositive(coins, 'coins');
    return this.run(tx, async (client) => {
      const issued = await this.ensureSystemAccount(client, CoinAccountKind.ISSUED);
      const escrow = await this.ensureEscrowAccount(client, competition);
      const posting = await this.transfer(client, {
        type: CoinPostingType.HOUSE_PREFUND,
        from: issued,
        to: escrow,
        amount: coins,
        allowNegativeFrom: true,
        reference,
      });
      return { escrowCoins: posting.toBalanceAfter, postingId: posting.id };
    });
  }

  async ensurePrizeCovered(
    competition: CoinCompetitionRef,
    grandPrizeCoins: number,
    tx?: CoinTx,
  ): Promise<void> {
    if (grandPrizeCoins <= 0) {
      return;
    }
    await this.run(tx, async (client) => {
      const escrow = await this.ensureEscrowAccount(client, competition);
      const shortfall = grandPrizeCoins - escrow.balanceCoins;
      if (shortfall > 0) {
        await this.prefundEscrow(shortfall, competition, {
          referenceType: 'PrizeCover',
          referenceId: `${competition.competitionType}:${competition.competitionId}`,
        }, client);
      }
    });
  }

  /**
   * Burns spendable user coins. Coins already in escrow are untouched and cannot be converted.
   */
  async convert(
    userId: string,
    coins: number,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ balanceCoins: number; payoutKobo: number; postingId: string }> {
    this.assertPositive(coins, 'coins');
    return this.run(tx, async (client) => {
      const user = await this.ensureUserAccount(client, userId);
      const issued = await this.ensureSystemAccount(client, CoinAccountKind.ISSUED);
      const posting = await this.transfer(client, {
        type: CoinPostingType.CONVERSION,
        from: user,
        to: issued,
        amount: coins,
        reference,
        walletType: WalletTransactionType.CONVERSION,
      });
      return {
        balanceCoins: posting.fromBalanceAfter,
        payoutKobo: this.conversionPayoutKobo(coins),
        postingId: posting.id,
      };
    });
  }

  async refundEntry(
    userId: string,
    coins: number,
    competition: CoinCompetitionRef,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ balanceCoins: number; postingId: string }> {
    this.assertPositive(coins, 'coins');
    return this.run(tx, async (client) => {
      const escrow = await this.ensureEscrowAccount(client, competition);
      const user = await this.ensureUserAccount(client, userId);
      const posting = await this.transfer(client, {
        type: CoinPostingType.REFUND,
        from: escrow,
        to: user,
        amount: coins,
        reference,
        walletType: WalletTransactionType.REFUND,
      });
      return { balanceCoins: posting.toBalanceAfter, postingId: posting.id };
    });
  }

  async refundToUser(
    userId: string,
    coins: number,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ balanceCoins: number }> {
    this.assertPositive(coins, 'coins');
    return this.run(tx, async (client) => {
      const issued = await this.ensureSystemAccount(client, CoinAccountKind.ISSUED);
      const user = await this.ensureUserAccount(client, userId);
      const posting = await this.transfer(client, {
        type: CoinPostingType.REFUND,
        from: issued,
        to: user,
        amount: coins,
        allowNegativeFrom: true,
        reference,
        walletType: WalletTransactionType.REFUND,
      });
      return { balanceCoins: posting.toBalanceAfter };
    });
  }

  async marketplaceTransfer(
    buyerId: string,
    sellerId: string,
    priceCoins: number,
    feeCoins: number,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ buyerBalance: number; sellerBalance: number }> {
    this.assertPositive(priceCoins, 'priceCoins');
    if (feeCoins < 0 || feeCoins > priceCoins) {
      throw new BadRequestException('Invalid marketplace fee');
    }
    return this.run(tx, async (client) => {
      const buyer = await this.ensureUserAccount(client, buyerId);
      const seller = await this.ensureUserAccount(client, sellerId);
      const house = await this.ensureSystemAccount(client, CoinAccountKind.HOUSE);
      const sellerProceeds = priceCoins - feeCoins;
      const sale = await this.transfer(client, {
        type: CoinPostingType.MARKETPLACE_SALE,
        from: buyer,
        to: seller,
        amount: sellerProceeds > 0 ? sellerProceeds : priceCoins,
        reference,
        walletType: WalletTransactionType.ENTRY,
        counterpartyWallet: sellerProceeds > 0
          ? { userId: sellerId, type: WalletTransactionType.MARKETPLACE_SELL_CREDIT }
          : undefined,
      });
      if (feeCoins > 0 && sellerProceeds > 0) {
        const buyerAfterSale = await this.ensureUserAccount(client, buyerId);
        await this.transfer(client, {
          type: CoinPostingType.MARKETPLACE_FEE,
          from: buyerAfterSale,
          to: house,
          amount: feeCoins,
          reference,
        });
      } else if (feeCoins > 0 && sellerProceeds === 0) {
        // Entire price is the fee; sale posting already moved it to seller — pull fee from seller.
        const sellerAfter = await this.ensureUserAccount(client, sellerId);
        await this.transfer(client, {
          type: CoinPostingType.MARKETPLACE_FEE,
          from: sellerAfter,
          to: house,
          amount: feeCoins,
          reference,
        });
      }
      return {
        buyerBalance: await this.getUserBalance(buyerId, client),
        sellerBalance: await this.getUserBalance(sellerId, client),
      };
    });
  }

  async adjustUser(
    userId: string,
    deltaCoins: number,
    reference: CoinReference = {},
    tx?: CoinTx,
  ): Promise<{ balanceCoins: number }> {
    if (deltaCoins === 0) {
      throw new BadRequestException('coins must not be zero');
    }
    return this.run(tx, async (client) => {
      const issued = await this.ensureSystemAccount(client, CoinAccountKind.ISSUED);
      const user = await this.ensureUserAccount(client, userId);
      if (deltaCoins > 0) {
        const posting = await this.transfer(client, {
          type: CoinPostingType.ADJUSTMENT,
          from: issued,
          to: user,
          amount: deltaCoins,
          allowNegativeFrom: true,
          reference,
          walletType: WalletTransactionType.ADJUSTMENT,
        });
        return { balanceCoins: posting.toBalanceAfter };
      }
      const posting = await this.transfer(client, {
        type: CoinPostingType.ADJUSTMENT,
        from: user,
        to: issued,
        amount: -deltaCoins,
        reference,
        walletType: WalletTransactionType.ADJUSTMENT,
      });
      return { balanceCoins: posting.fromBalanceAfter };
    });
  }

  private assertPositive(n: number, name: string): void {
    if (!Number.isInteger(n) || n <= 0) {
      throw new BadRequestException(`${name} must be a positive integer`);
    }
  }

  private async run<T>(tx: CoinTx | undefined, fn: (client: CoinTx) => Promise<T>): Promise<T> {
    if (tx) {
      return fn(tx);
    }
    return this.prisma.$transaction((client) => fn(client));
  }

  private async ensureSystemAccount(
    tx: CoinTx,
    kind: typeof CoinAccountKind.ISSUED | typeof CoinAccountKind.HOUSE,
  ) {
    const ownerKey = kind === CoinAccountKind.ISSUED ? ISSUED_OWNER_KEY : HOUSE_OWNER_KEY;
    return this.ensureAccount(tx, {
      kind,
      ownerKey,
    });
  }

  private async ensureUserAccount(tx: CoinTx, userId: string) {
    return this.ensureAccount(tx, {
      kind: CoinAccountKind.USER,
      ownerKey: userOwnerKey(userId),
      userId,
    });
  }

  private async ensureEscrowAccount(tx: CoinTx, competition: CoinCompetitionRef) {
    return this.ensureAccount(tx, {
      kind: CoinAccountKind.ESCROW,
      ownerKey: escrowOwnerKey(competition.competitionType, competition.competitionId),
      competitionType: competition.competitionType,
      competitionId: competition.competitionId,
    });
  }

  private async ensureAccount(
    tx: CoinTx,
    data: {
      kind: CoinAccountKind;
      ownerKey: string;
      userId?: string;
      competitionType?: CoinCompetitionType;
      competitionId?: string;
    },
  ) {
    const existing = await tx.coinAccount.findUnique({
      where: { ownerKey: data.ownerKey },
    });
    if (existing) {
      return existing;
    }
    try {
      return await tx.coinAccount.create({
        data: {
          kind: data.kind,
          ownerKey: data.ownerKey,
          userId: data.userId,
          competitionType: data.competitionType,
          competitionId: data.competitionId,
          balanceCoins: 0,
        },
      });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'P2002') {
        return tx.coinAccount.findUniqueOrThrow({ where: { ownerKey: data.ownerKey } });
      }
      throw err;
    }
  }

  private async transfer(
    tx: CoinTx,
    params: {
      type: CoinPostingType;
      from: { id: string; kind: CoinAccountKind; userId?: string | null; balanceCoins: number };
      to: { id: string; kind: CoinAccountKind; userId?: string | null; balanceCoins: number };
      amount: number;
      allowNegativeFrom?: boolean;
      reference: CoinReference;
      walletType?: WalletTransactionType;
      counterpartyWallet?: { userId: string; type: WalletTransactionType };
    },
  ) {
    const fromFresh = await tx.coinAccount.findUniqueOrThrow({ where: { id: params.from.id } });
    const toFresh = await tx.coinAccount.findUniqueOrThrow({ where: { id: params.to.id } });
    if (!params.allowNegativeFrom && fromFresh.balanceCoins < params.amount) {
      throw new BadRequestException('Insufficient coin balance');
    }
    const fromBalanceAfter = fromFresh.balanceCoins - params.amount;
    const toBalanceAfter = toFresh.balanceCoins + params.amount;
    await tx.coinAccount.update({
      where: { id: fromFresh.id },
      data: { balanceCoins: fromBalanceAfter },
    });
    await tx.coinAccount.update({
      where: { id: toFresh.id },
      data: { balanceCoins: toBalanceAfter },
    });
    const posting = await tx.coinPosting.create({
      data: {
        type: params.type,
        amountCoins: params.amount,
        fromAccountId: fromFresh.id,
        toAccountId: toFresh.id,
        fromBalanceAfter,
        toBalanceAfter,
        referenceType: params.reference.referenceType,
        referenceId: params.reference.referenceId,
        metadata: params.reference.metadata as Prisma.InputJsonValue | undefined,
      },
    });
    if (fromFresh.kind === CoinAccountKind.USER && fromFresh.userId) {
      await this.syncUserWallet(tx, fromFresh.userId, fromBalanceAfter, {
        type: params.walletType ?? WalletTransactionType.ENTRY,
        amount: -params.amount,
        reference: params.reference,
      });
    }
    if (toFresh.kind === CoinAccountKind.USER && toFresh.userId) {
      await this.syncUserWallet(tx, toFresh.userId, toBalanceAfter, {
        type: params.counterpartyWallet?.type
          ?? params.walletType
          ?? WalletTransactionType.MINT,
        amount: params.amount,
        reference: params.reference,
      });
    }
    return { ...posting, fromBalanceAfter, toBalanceAfter };
  }

  private async syncUserWallet(
    tx: CoinTx,
    userId: string,
    balanceCoins: number,
    row: {
      type: WalletTransactionType;
      amount: number;
      reference: CoinReference;
    },
  ) {
    await tx.userWallet.upsert({
      where: { userId },
      create: { userId, balanceCoins },
      update: { balanceCoins },
    });
    await tx.walletTransaction.create({
      data: {
        userId,
        amountCoins: row.amount,
        type: row.type,
        referenceType: row.reference.referenceType,
        referenceId: row.reference.referenceId,
        balanceCoinsAfter: balanceCoins,
        metadata: row.reference.metadata as Prisma.InputJsonValue | undefined,
      },
    });
  }
}
