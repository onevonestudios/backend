import { BadRequestException } from '@nestjs/common';
import {
  CoinAccountKind,
  CoinCompetitionType,
  CoinPostingType,
} from '@prisma/client';
import { CoinService } from './coin.service';
import { HOUSE_OWNER_KEY, ISSUED_OWNER_KEY, escrowOwnerKey, userOwnerKey } from './coin.constants';

type Account = {
  id: string;
  kind: CoinAccountKind;
  ownerKey: string;
  userId: string | null;
  competitionType: CoinCompetitionType | null;
  competitionId: string | null;
  balanceCoins: number;
};

function createFakePrisma() {
  const accounts = new Map<string, Account>();
  const postings: Array<Record<string, unknown>> = [];
  const wallets = new Map<string, { userId: string; balanceCoins: number }>();
  const walletTx: Array<Record<string, unknown>> = [];
  let seq = 1;
  const id = (p: string) => `${p}-${seq++}`;

  const client = {
    coinAccount: {
      findUnique: jest.fn(async ({ where }: { where: { ownerKey?: string; id?: string } }) => {
        if (where.ownerKey) {
          return [...accounts.values()].find((a) => a.ownerKey === where.ownerKey) ?? null;
        }
        if (where.id) return accounts.get(where.id) ?? null;
        return null;
      }),
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { ownerKey?: string; id?: string } }) => {
        const found = where.id
          ? accounts.get(where.id)
          : [...accounts.values()].find((a) => a.ownerKey === where.ownerKey);
        if (!found) throw new Error('not found');
        return found;
      }),
      create: jest.fn(async ({ data }: { data: Partial<Account> }) => {
        const row: Account = {
          id: id('acc'),
          kind: data.kind as CoinAccountKind,
          ownerKey: data.ownerKey as string,
          userId: data.userId ?? null,
          competitionType: data.competitionType ?? null,
          competitionId: data.competitionId ?? null,
          balanceCoins: data.balanceCoins ?? 0,
        };
        accounts.set(row.id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: { balanceCoins: number } }) => {
        const row = accounts.get(where.id);
        if (!row) throw new Error('not found');
        row.balanceCoins = data.balanceCoins;
        return row;
      }),
    },
    coinPosting: {
      findFirst: jest.fn(async ({ where }: { where: Record<string, string> }) => {
        return (
          postings.find(
            (p) =>
              p.type === where.type &&
              p.referenceType === where.referenceType &&
              p.referenceId === where.referenceId,
          ) ?? null
        );
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: id('post'), ...data };
        postings.push(row);
        return row;
      }),
    },
    userWallet: {
      upsert: jest.fn(async ({
        where,
        create,
        update,
      }: {
        where: { userId: string };
        create: { userId: string; balanceCoins: number };
        update: { balanceCoins: number };
      }) => {
        const next = wallets.get(where.userId);
        const balanceCoins = next ? update.balanceCoins : create.balanceCoins;
        const row = { userId: where.userId, balanceCoins };
        wallets.set(where.userId, row);
        return row;
      }),
    },
    walletTransaction: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: id('wtx'), ...data };
        walletTx.push(row);
        return row;
      }),
    },
  };

  const prisma = {
    ...client,
    $transaction: jest.fn(async (fn: (tx: typeof client) => Promise<unknown>) => fn(client)),
  };

  return { prisma, accounts, postings, wallets };
}

function accountByKey(accounts: Map<string, Account>, key: string) {
  return [...accounts.values()].find((a) => a.ownerKey === key);
}

describe('CoinService', () => {
  const competition = {
    competitionType: CoinCompetitionType.LEAGUE,
    competitionId: 'league-1',
  };

  const deps = () => {
    const fake = createFakePrisma();
    const config = {
      get: jest.fn((key: string) => {
        if (key === 'COIN_PEG_KOBO') return '100';
        if (key === 'COIN_CONVERSION_FEE_BPS') return '100';
        return undefined;
      }),
    };
    const service = new CoinService(fake.prisma as never, config as never);
    return { service, ...fake };
  };

  it('mints the net settled amount only (kobo / peg)', () => {
    const { service } = deps();
    expect(service.coinsFromSettledKobo(3000)).toBe(30);
    expect(service.coinsFromSettledKobo(99)).toBe(0);
    expect(service.coinsFromSettledKobo(100)).toBe(1);
  });

  it('mints coins from issued to the user and records a posting', async () => {
    const { service, accounts, postings } = deps();
    const result = await service.mint('user-1', 100, {
      referenceType: 'StripePaymentIntent',
      referenceId: 'pi_1',
    });
    expect(result.balanceCoins).toBe(100);
    const user = accountByKey(accounts, userOwnerKey('user-1'));
    const issued = accountByKey(accounts, ISSUED_OWNER_KEY);
    expect(user?.balanceCoins).toBe(100);
    expect(issued?.balanceCoins).toBe(-100);
    expect(postings[0].type).toBe(CoinPostingType.MINT);
    expect(postings[0].amountCoins).toBe(100);
  });

  it('is idempotent on the same mint reference', async () => {
    const { service, postings } = deps();
    const ref = { referenceType: 'StripePaymentIntent', referenceId: 'pi_dup' };
    await service.mint('user-1', 50, ref);
    const second = await service.mint('user-1', 50, ref);
    expect(second.balanceCoins).toBe(50);
    expect(postings).toHaveLength(1);
  });

  it('debits entry into escrow as one posting', async () => {
    const { service, accounts, postings } = deps();
    await service.mint('user-1', 80);
    const result = await service.debitEntry('user-1', 30, competition, {
      referenceType: 'LeagueRegistration',
      referenceId: 'reg-1',
    });
    expect(result.balanceCoins).toBe(50);
    expect(accountByKey(accounts, userOwnerKey('user-1'))?.balanceCoins).toBe(50);
    expect(accountByKey(accounts, escrowOwnerKey(competition.competitionType, competition.competitionId))?.balanceCoins).toBe(30);
    expect(postings.some((p) => p.type === CoinPostingType.ENTRY && p.amountCoins === 30)).toBe(true);
  });

  it('rejects entry when the user has insufficient coins', async () => {
    const { service } = deps();
    await service.mint('user-1', 10);
    await expect(service.debitEntry('user-1', 11, competition)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('debits an access fee straight to the house without touching any escrow', async () => {
    const { service, accounts, postings } = deps();
    await service.mint('user-1', 120);
    const result = await service.debitToHouse('user-1', 100, {
      referenceType: 'MobileDayPass',
      referenceId: 'user-1:2026-12-15',
    });
    expect(result.balanceCoins).toBe(20);
    expect(accountByKey(accounts, HOUSE_OWNER_KEY)?.balanceCoins).toBe(100);
    expect([...accounts.values()].some((a) => a.kind === CoinAccountKind.ESCROW)).toBe(false);
    expect(postings.at(-1)).toMatchObject({ type: CoinPostingType.ENTRY, amountCoins: 100 });
  });

  it('rejects an access fee when the user has insufficient coins', async () => {
    const { service, accounts } = deps();
    await service.mint('user-1', 99);
    await expect(service.debitToHouse('user-1', 100)).rejects.toBeInstanceOf(BadRequestException);
    expect(accountByKey(accounts, userOwnerKey('user-1'))?.balanceCoins).toBe(99);
  });

  it('rejects a prize that exceeds escrow', async () => {
    const { service } = deps();
    await service.mint('user-1', 20);
    await service.debitEntry('user-1', 20, competition);
    await expect(service.creditPrize('user-2', 21, competition)).rejects.toThrow(
      'Prize exceeds competition escrow',
    );
  });

  it('credits a prize from escrow then sends surplus to the house', async () => {
    const { service, accounts } = deps();
    await service.mint('user-1', 100);
    await service.debitEntry('user-1', 100, competition);
    await service.creditPrize('user-2', 70, competition);
    const surplus = await service.releaseSurplus(competition);
    expect(surplus.surplusCoins).toBe(30);
    expect(accountByKey(accounts, userOwnerKey('user-2'))?.balanceCoins).toBe(70);
    expect(accountByKey(accounts, escrowOwnerKey(competition.competitionType, competition.competitionId))?.balanceCoins).toBe(0);
    expect(accountByKey(accounts, HOUSE_OWNER_KEY)?.balanceCoins).toBe(30);
  });

  it('does not convert coins that sit in escrow', async () => {
    const { service, accounts } = deps();
    await service.mint('user-1', 40);
    await service.debitEntry('user-1', 25, competition);
    await expect(service.convert('user-1', 16)).rejects.toBeInstanceOf(BadRequestException);
    const converted = await service.convert('user-1', 15);
    expect(converted.balanceCoins).toBe(0);
    expect(converted.payoutKobo).toBe(1485); // 15 coins * 100 kobo minus 1%
    expect(accountByKey(accounts, escrowOwnerKey(competition.competitionType, competition.competitionId))?.balanceCoins).toBe(25);
  });

  it('refunds an entry from escrow back to the user', async () => {
    const { service, accounts } = deps();
    await service.mint('user-1', 40);
    await service.debitEntry('user-1', 40, competition);
    const result = await service.refundEntry('user-1', 40, competition);
    expect(result.balanceCoins).toBe(40);
    expect(accountByKey(accounts, userOwnerKey('user-1'))?.balanceCoins).toBe(40);
    expect(
      accountByKey(accounts, escrowOwnerKey(competition.competitionType, competition.competitionId))
        ?.balanceCoins,
    ).toBe(0);
  });

  it('moves marketplace proceeds to the seller and the fee to the house', async () => {
    const { service, accounts } = deps();
    await service.mint('buyer', 100);
    await service.marketplaceTransfer('buyer', 'seller', 100, 10, {
      referenceType: 'PromotionalCardMarketplaceListing',
      referenceId: 'listing-1',
    });
    expect(accountByKey(accounts, userOwnerKey('buyer'))?.balanceCoins).toBe(0);
    expect(accountByKey(accounts, userOwnerKey('seller'))?.balanceCoins).toBe(90);
    expect(accountByKey(accounts, HOUSE_OWNER_KEY)?.balanceCoins).toBe(10);
  });

  it('covers an advertised prize by prefilling escrow from issued', async () => {
    const { service, accounts } = deps();
    await service.ensurePrizeCovered(competition, 500);
    expect(
      accountByKey(accounts, escrowOwnerKey(competition.competitionType, competition.competitionId))
        ?.balanceCoins,
    ).toBe(500);
    expect(accountByKey(accounts, ISSUED_OWNER_KEY)?.balanceCoins).toBe(-500);
  });
});
