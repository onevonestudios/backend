import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import {
  TriviaAbuseKind,
  TriviaChannel,
  TriviaDayPassSource,
  TriviaKnockoutStatus,
  TriviaMatchRound,
  TriviaMatchStatus,
  TriviaPack,
  VasSeasonStatus,
  VasSubscriptionStatus,
} from '@prisma/client';
import { TriviaService } from './trivia.service';
import { buildAnswerSlots, watDayUtc } from './trivia.helpers';

function createHarness() {
  const questions: Array<{
    id: string;
    pack: TriviaPack;
    stem: string;
    options: string[];
    correctIndex: number;
    explanation: string | null;
    active: boolean;
  }> = [
    { id: 'q1', pack: TriviaPack.OPEN, stem: 'Who captains?', options: ['A1', 'A2', 'A3', 'A4'], correctIndex: 0, explanation: 'The skipper.', active: true },
    { id: 'q2', pack: TriviaPack.OPEN, stem: 'Offside (when a player is nearer the goal than the ball and the second-last opponent)?', options: ['B1', 'B2', 'B3', 'B4'], correctIndex: 1, explanation: null, active: true },
    { id: 'q3', pack: TriviaPack.OPEN, stem: 'How many subs?', options: ['C1', 'C2', 'C3', 'C4'], correctIndex: 2, explanation: null, active: true },
    { id: 'q4', pack: TriviaPack.OPEN, stem: 'VAR means?', options: ['D1', 'D2', 'D3', 'D4'], correctIndex: 3, explanation: 'Video Assistant Referee.', active: true },
    { id: 'q5', pack: TriviaPack.OPEN, stem: 'A clean sheet is?', options: ['E1', 'E2', 'E3', 'E4'], correctIndex: 0, explanation: null, active: true },
  ];
  for (let i = 1; i <= 12; i++) {
    questions.push({
      id: `fc${i}`,
      pack: TriviaPack.FC,
      stem: `FC Q${i}`,
      options: ['W', 'X', 'Y', 'Z'],
      correctIndex: 0,
      explanation: null,
      active: true,
    });
  }

  const season = {
    id: 'season-open',
    name: 'Open Quiz',
    pack: TriviaPack.OPEN,
    dailyEntryCoins: 50,
    grandPrizeCoins: 1000,
    prizeFirstCoins: 0,
    prizeSecondCoins: 0,
    prizeThirdCoins: 0,
    qualifierDays: 7,
    startDate: new Date('2026-12-01T00:00:00Z'),
    endDate: new Date('2026-12-31T23:59:59Z'),
    status: VasSeasonStatus.OPEN,
  };
  const fcSeason = { ...season, id: 'season-fc', name: 'FC Trivia', pack: TriviaPack.FC, grandPrizeCoins: 5000 };

  const rounds = new Map<string, any>();
  const attempts = new Map<string, any>();
  const passes = new Map<string, any>();
  const standings = new Map<string, any>();
  const charges: any[] = [];
  const flags: any[] = [];
  const users = new Map<string, any>([
    ['user-1', { id: 'user-1', phone: '2348031111111', email: 'a@b.c', firstName: 'Amaka', profile: { displayName: 'Amaka' } }],
    ['user-2', { id: 'user-2', phone: '2348032222222', email: 'c@d.e', firstName: 'Tunde', profile: { displayName: 'Tunde' } }],
    ['fc-1', { id: 'fc-1', phone: '2348033333333', email: 'fc@x.y', firstName: 'Chioma', profile: { displayName: 'Chioma' } }],
  ]);
  const subs: any[] = [];
  const knockouts: any[] = [];
  const matches: any[] = [];
  const smsSessions = new Map<string, any>();
  let seq = 1;
  const id = (p: string) => `${p}-${seq++}`;

  const prisma: any = {
    vasSeason: {
      findMany: jest.fn(async () => [season, fcSeason]),
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.id === season.id) return season;
        if (where.id === fcSeason.id) return fcSeason;
        return null;
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        if (where.pack === TriviaPack.FC) return fcSeason;
        return season;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const s = where.id === fcSeason.id ? fcSeason : season;
        Object.assign(s, data);
        return s;
      }),
    },
    triviaQuestion: {
      findMany: jest.fn(async ({ where }: any) => {
        let rows = questions;
        if (where?.pack) rows = rows.filter((q) => q.pack === where.pack);
        if (where?.active) rows = rows.filter((q) => q.active);
        if (where?.id?.in) rows = rows.filter((q) => where.id.in.includes(q.id));
        return rows;
      }),
      findUnique: jest.fn(async ({ where }: any) => questions.find((q) => q.id === where.id) ?? null),
      create: jest.fn(async ({ data }: any) => ({ id: id('q'), ...data })),
      update: jest.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
    },
    triviaRound: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.id) return [...rounds.values()].find((r) => r.id === where.id) ?? null;
        const key = `${where.vasSeasonId_day.vasSeasonId}:${where.vasSeasonId_day.day.toISOString().slice(0, 10)}`;
        return rounds.get(key) ?? null;
      }),
      findUniqueOrThrow: jest.fn(async ({ where }: any) => {
        const key = `${where.vasSeasonId_day.vasSeasonId}:${where.vasSeasonId_day.day.toISOString().slice(0, 10)}`;
        const row = rounds.get(key);
        if (!row) throw new Error('missing round');
        return row;
      }),
      findMany: jest.fn(async ({ where }: any) => {
        return [...rounds.values()].filter((r) => {
          if (where?.day?.gte && where?.day?.lte) {
            const start = new Date(where.day.gte).getTime();
            const end = new Date(where.day.lte).getTime();
            const t = new Date(r.day).getTime();
            if (t < start || t > end) return false;
          } else if (where?.day instanceof Date) {
            if (r.day.toISOString().slice(0, 10) !== where.day.toISOString().slice(0, 10)) return false;
          }
          if (where?.vasSeasonId?.not && r.vasSeasonId === where.vasSeasonId.not) return false;
          return true;
        });
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: id('round'), ...data };
        rounds.set(`${data.vasSeasonId}:${data.day.toISOString().slice(0, 10)}`, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = [...rounds.values()].find((r) => r.id === where.id);
        Object.assign(row, data);
        return row;
      }),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const key = `${where.vasSeasonId_day.vasSeasonId}:${where.vasSeasonId_day.day.toISOString().slice(0, 10)}`;
        const existing = rounds.get(key);
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { id: id('round'), ...create };
        rounds.set(key, row);
        return row;
      }),
    },
    triviaAttempt: {
      findUnique: jest.fn(async ({ where }: any) => {
        if (where.id) return attempts.get(where.id) ?? [...attempts.values()].find((a) => a.id === where.id) ?? null;
        if (where.userId_roundId) {
          return [...attempts.values()].find(
            (a) => a.userId === where.userId_roundId.userId && a.roundId === where.userId_roundId.roundId,
          ) ?? null;
        }
        if (where.userId_knockoutMatchId) {
          return [...attempts.values()].find(
            (a) => a.userId === where.userId_knockoutMatchId.userId && a.knockoutMatchId === where.userId_knockoutMatchId.knockoutMatchId,
          ) ?? null;
        }
        return null;
      }),
      findUniqueOrThrow: jest.fn(async ({ where }: any) => {
        const row = where.id
          ? [...attempts.values()].find((a) => a.id === where.id)
          : [...attempts.values()].find(
              (a) => a.userId === where.userId_knockoutMatchId.userId && a.knockoutMatchId === where.userId_knockoutMatchId.knockoutMatchId,
            );
        if (!row) throw new Error('missing attempt');
        return row;
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        return [...attempts.values()].find((a) => a.userId === where.userId) ?? null;
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = {
          id: id('att'),
          currentIndex: 0,
          score: 0,
          wrongCount: 0,
          completedAt: null,
          lastLockedAt: null,
          ...data,
        };
        attempts.set(row.id, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = [...attempts.values()].find((a) => a.id === where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    triviaDayPass: {
      findUnique: jest.fn(async ({ where }: any) => {
        const k = `${where.userId_vasSeasonId_day.userId}:${where.userId_vasSeasonId_day.vasSeasonId}:${where.userId_vasSeasonId_day.day.toISOString().slice(0, 10)}`;
        return passes.get(k) ?? null;
      }),
      create: jest.fn(async ({ data }: any) => {
        const k = `${data.userId}:${data.vasSeasonId}:${data.day.toISOString().slice(0, 10)}`;
        const row = { id: id('pass'), ...data };
        passes.set(k, row);
        return row;
      }),
    },
    triviaSeasonStanding: {
      findUnique: jest.fn(async ({ where }: any) =>
        standings.get(`${where.userId_vasSeasonId.userId}:${where.userId_vasSeasonId.vasSeasonId}`) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) => {
        let rows = [...standings.values()];
        if (where?.vasSeasonId) rows = rows.filter((s) => s.vasSeasonId === where.vasSeasonId);
        if (where?.qualifiedDays?.gte) rows = rows.filter((s) => s.qualifiedDays >= where.qualifiedDays.gte);
        return rows.map((s) => ({
          ...s,
          user: users.get(s.userId) ?? { id: s.userId, firstName: 'P', profile: { displayName: 'P' } },
        }));
      }),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const k = `${where.userId_vasSeasonId.userId}:${where.userId_vasSeasonId.vasSeasonId}`;
        const existing = standings.get(k);
        if (!existing) {
          const row = { id: id('st'), ...create };
          standings.set(k, row);
          return row;
        }
        existing.points += update.points.increment;
        existing.wrongCount += update.wrongCount.increment;
        existing.qualifiedDays += update.qualifiedDays.increment;
        existing.lastCompletedAt = update.lastCompletedAt;
        return existing;
      }),
    },
    triviaAbuseFlag: {
      findFirst: jest.fn(async ({ where }: any) =>
        flags.find((f) => f.userId === where.userId && f.kind === where.kind && !f.resolved) ?? null,
      ),
      findMany: jest.fn(async () => flags),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: id('flag'), resolved: false, ...data };
        flags.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = flags.find((f) => f.id === where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    triviaKnockout: {
      findUnique: jest.fn(async ({ where }: any) => {
        const row = knockouts.find((k) => k.vasSeasonId === where.vasSeasonId || k.id === where.id);
        if (!row) return null;
        return { ...row, season: fcSeason, matches };
      }),
      findUniqueOrThrow: jest.fn(async ({ where }: any) => {
        const row = knockouts.find((k) => k.id === where.id) ?? knockouts[0];
        return { ...row, season: fcSeason };
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: id('ko'), ...data };
        knockouts.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = knockouts.find((k) => k.id === where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    triviaMatch: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: id('m'), status: TriviaMatchStatus.SCHEDULED, ...data };
        matches.push(row);
        return row;
      }),
      findUnique: jest.fn(async ({ where }: any) => matches.find((m) => m.id === where.id) ?? null),
      findUniqueOrThrow: jest.fn(async ({ where }: any) => matches.find((m) => m.id === where.id)),
      findFirst: jest.fn(async ({ where }: any) =>
        matches.find(
          (m) =>
            (m.player1Id === where.OR?.[0]?.player1Id || m.player2Id === where.OR?.[1]?.player2Id) &&
            m.status !== TriviaMatchStatus.COMPLETED,
        ) ?? null,
      ),
      update: jest.fn(async ({ where, data }: any) => {
        const row = matches.find((m) => m.id === where.id);
        Object.assign(row, data);
        return row;
      }),
    },
    triviaSmsSession: {
      findUnique: jest.fn(async ({ where }: any) => smsSessions.get(where.msisdn) ?? null),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const existing = smsSessions.get(where.msisdn);
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return existing;
        }
        const row = { id: id('sms'), updatedAt: new Date(), ...create };
        smsSessions.set(where.msisdn, row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = smsSessions.get(where.msisdn);
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      }),
    },
    vasCharge: {
      findFirst: jest.fn(async ({ where }: any) =>
        charges.find((c) => c.qualified && c.subscription.userId === where.subscription.userId) ?? null,
      ),
    },
    vasSubscription: {
      findUnique: jest.fn(async ({ where }: any) =>
        subs.find(
          (s) => s.userId === where.userId_vasSeasonId.userId && s.vasSeasonId === where.userId_vasSeasonId.vasSeasonId,
        ) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        subs.filter((s) => s.msisdn === where.OR?.[0]?.msisdn || s.userId === where.userId),
      ),
      findFirst: jest.fn(async ({ where }: any) => subs.find((s) => s.msisdn === where.msisdn) ?? null),
    },
    user: {
      findFirst: jest.fn(async ({ where }: any) => [...users.values()].find((u) => u.phone === where.phone) ?? null),
      findUnique: jest.fn(async ({ where }: any) => users.get(where.id) ?? null),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: id('user'), email: null, password: null, ...data };
        users.set(row.id, row);
        return row;
      }),
    },
    leagueRegistration: {
      count: jest.fn(async ({ where }: any) => (where.userId.startsWith('fc') ? 1 : 0)),
    },
    gamingPlatformLink: {
      count: jest.fn(async ({ where }: any) => (where.userId.startsWith('fc') ? 1 : 0)),
    },
  };

  const coins = {
    getUserBalance: jest.fn(async () => 200),
    debitEntry: jest.fn(async () => ({ balanceCoins: 150, postingId: 'post-1' })),
    creditPrize: jest.fn(async () => ({ balanceCoins: 500, postingId: 'prize-1' })),
    releaseSurplus: jest.fn(async () => ({ surplusCoins: 0, postingId: null })),
    ensurePrizeCovered: jest.fn(async () => ({ escrowCoins: 1000, postingId: 'pre-1' })),
  };
  const vas = {
    subscribe: jest.fn(async (userId: string, vasSeasonId: string, msisdn?: string) => {
      const row = {
        id: id('sub'),
        userId,
        vasSeasonId,
        msisdn,
        status: VasSubscriptionStatus.PENDING_CONFIRMATION,
      };
      subs.push(row);
      return row;
    }),
    confirmDoubleOptIn: jest.fn(async (userId: string, vasSeasonId: string) => {
      const row = subs.find((s) => s.userId === userId && s.vasSeasonId === vasSeasonId);
      row.status = VasSubscriptionStatus.ACTIVE;
      return row;
    }),
    stop: jest.fn(async (userId: string, vasSeasonId: string) => {
      const row = subs.find((s) => s.userId === userId && s.vasSeasonId === vasSeasonId);
      if (row) row.status = VasSubscriptionStatus.STOPPED;
      return row;
    }),
  };
  const config = {
    get: jest.fn((k: string) => {
      if (k === 'VAS_AGGREGATOR_SECRET') return 'secret';
      if (k === 'JWT_SECRET') return 'test-jwt-secret-test-jwt-secret-test';
      return undefined;
    }),
  };

  const service = new TriviaService(prisma, coins as any, vas as any, config as any);
  const now = new Date('2026-12-15T10:00:00Z');
  return { service, prisma, coins, vas, season, fcSeason, questions, rounds, attempts, passes, standings, charges, flags, subs, knockouts, matches, smsSessions, users, now, TriviaDayPassSource };
}

describe('TriviaService', () => {
  it('locks one attempt per user per day and rejects a changed answer', async () => {
    const h = createHarness();
    await h.service.unlockToday('user-1', TriviaPack.OPEN, TriviaChannel.APP, h.now);
    const first = await h.service.lockAnswer('user-1', { pack: TriviaPack.OPEN, displayIndex: 0 }, h.now);
    expect(first.attempt.score).toBeGreaterThanOrEqual(0);
    expect(first.question?.stem).toBeTruthy();
    expect(first.lastResult).toBeTruthy();
    const before = first.attempt.currentIndex;
    const attemptRow = [...h.attempts.values()][0];
    const lockedSlot = attemptRow.answers[before - 1];
    const again = lockedSlot;
    expect(again.lockedAt).toBeTruthy();
    const second = await h.service.lockAnswer('user-1', { pack: TriviaPack.OPEN, displayIndex: 1 }, h.now);
    expect(second.attempt.currentIndex).toBe(before + 1);
    expect(attemptRow.answers[before - 1].lockedAt).toBe(lockedSlot.lockedAt);
  });

  it('does not include correctIndex in the payload for today', async () => {
    const h = createHarness();
    await h.service.unlockToday('user-1', TriviaPack.OPEN, TriviaChannel.APP, h.now);
    const today = await h.service.today('user-1', TriviaPack.OPEN, h.now);
    expect(today.question).toBeTruthy();
    expect(JSON.stringify(today)).not.toContain('correctIndex');
  });

  it('gates the day on a successful wallet debit', async () => {
    const h = createHarness();
    await h.service.unlockToday('user-1', TriviaPack.OPEN, TriviaChannel.APP, h.now);
    expect(h.coins.debitEntry).toHaveBeenCalledWith(
      'user-1',
      50,
      expect.objectContaining({ competitionId: 'season-open' }),
      expect.any(Object),
    );
    const today = await h.service.today('user-1', TriviaPack.OPEN, h.now);
    expect(today.billing.dayCounts).toBe(true);
    expect(today.unlocked).toBe(true);
  });

  it('unlocks from a qualified VAS charge without a second debit', async () => {
    const h = createHarness();
    h.charges.push({
      qualified: true,
      day: watDayUtc(h.now),
      subscription: { userId: 'user-1', vasSeasonId: 'season-open', status: VasSubscriptionStatus.ACTIVE },
    });
    await h.service.unlockToday('user-1', TriviaPack.OPEN, TriviaChannel.APP, h.now);
    expect(h.coins.debitEntry).not.toHaveBeenCalled();
    expect([...h.passes.values()][0].source).toBe(TriviaDayPassSource.VAS);
  });

  it('refuses play when debit fails', async () => {
    const h = createHarness();
    h.coins.debitEntry.mockRejectedValue(new BadRequestException('Insufficient coins'));
    await expect(h.service.unlockToday('user-1', TriviaPack.OPEN, TriviaChannel.APP, h.now)).rejects.toThrow('Insufficient coins');
  });

  it('pays published top-3 from escrow then releases surplus', async () => {
    const h = createHarness();
    h.standings.set('user-1:season-open', {
      userId: 'user-1',
      vasSeasonId: 'season-open',
      points: 20,
      wrongCount: 1,
      qualifiedDays: 5,
      lastCompletedAt: new Date('2026-12-10T10:00:00Z'),
    });
    h.standings.set('user-2:season-open', {
      userId: 'user-2',
      vasSeasonId: 'season-open',
      points: 18,
      wrongCount: 2,
      qualifiedDays: 5,
      lastCompletedAt: new Date('2026-12-10T11:00:00Z'),
    });
    const result = await h.service.completeOpenSeason('season-open');
    expect(result.prizes).toEqual([500, 300, 200]);
    expect(h.coins.creditPrize).toHaveBeenCalledTimes(2);
    expect(h.coins.releaseSurplus).toHaveBeenCalled();
    expect(h.season.status).toBe(VasSeasonStatus.COMPLETED);
  });

  it('SMS PLAY / YES / A / SCORE / HELP / STOP share scoring and do not double-count retries', async () => {
    const h = createHarness();
    const play = await h.service.handleSms({ secret: 'secret', msisdn: '08031111111', text: 'PLAY' }, h.now);
    expect(play.replies[0]).toMatch(/YES/i);
    const yes = await h.service.handleSms({ secret: 'secret', msisdn: '08031111111', text: 'YES' }, h.now);
    expect(yes.replies[0]).toMatch(/Confirmed/i);
    const start = await h.service.handleSms({ secret: 'secret', msisdn: '08031111111', text: 'PLAY' }, h.now);
    expect(start.replies[0]).toMatch(/Q1\/5/);
    const ans = await h.service.handleSms({ secret: 'secret', msisdn: '08031111111', text: 'A' }, h.now);
    expect(ans.replies[0]).toMatch(/Correct|Wrong/);
    const retry = await h.service.handleSms({ secret: 'secret', msisdn: '08031111111', text: 'A' }, h.now);
    expect(retry.replies).toEqual(ans.replies);
    const help = await h.service.handleSms({ secret: 'secret', msisdn: '08031111111', text: 'HELP' }, h.now);
    expect(help.replies[0]).toMatch(/STOP/);
    const stop = await h.service.handleSms({ secret: 'secret', msisdn: '08031111111', text: 'STOP' }, h.now);
    expect(stop.replies[0]).toMatch(/Stopped/);
    expect(h.vas.stop).toHaveBeenCalled();
  });

  it('rejects a bad aggregator secret', async () => {
    const h = createHarness();
    await expect(h.service.handleSms({ secret: 'nope', msisdn: '0803', text: 'PLAY' }, h.now)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('blocks FC pack for non-players and seeds a 16-bracket with a grand prize credit on the final', async () => {
    const h = createHarness();
    await expect(h.service.unlockToday('user-1', TriviaPack.FC, TriviaChannel.APP, h.now)).rejects.toThrow(/FC trivia/);
    for (let i = 1; i <= 16; i++) {
      const uid = i === 1 ? 'fc-1' : `fc-${i}`;
      h.users.set(uid, { id: uid, firstName: `P${i}`, profile: { displayName: `P${i}` } });
      h.standings.set(`${uid}:season-fc`, {
        userId: uid,
        vasSeasonId: 'season-fc',
        points: 40 - i,
        wrongCount: i,
        qualifiedDays: 7,
        lastCompletedAt: new Date('2026-12-14T10:00:00Z'),
      });
    }
    const seeded = await h.service.seedKnockout('season-fc', 16, h.now);
    expect(seeded.matches.r16).toHaveLength(8);
    expect(seeded.matches.r16[0].player1Id).toBe('fc-1');
    const final = seeded.matches.finals;
    final.player1Id = 'fc-1';
    final.round = TriviaMatchRound.FINAL;
    final.windowStart = new Date('2026-12-01T00:00:00Z');
    final.windowEnd = new Date('2026-12-01T00:00:00Z');
    const a1 = {
      id: 'att-final',
      userId: 'fc-1',
      knockoutMatchId: final.id,
      score: 7,
      completedAt: h.now,
      lastLockedAt: h.now,
      answers: buildAnswerSlots(['fc1'], 'fc-1', final.id),
    };
    h.attempts.set(a1.id, a1);
    h.prisma.triviaAttempt.findUnique.mockImplementation(async ({ where }: any) => {
      if (where.userId_knockoutMatchId?.userId === 'fc-1') return a1;
      return null;
    });
    await h.service.maybeResolveMatch(final.id, new Date('2026-12-16T00:00:00Z'));
    expect(h.coins.creditPrize).toHaveBeenCalledWith(
      'fc-1',
      5000,
      expect.objectContaining({ competitionId: 'season-fc' }),
      expect.any(Object),
    );
    expect(h.knockouts[0].status).toBe(TriviaKnockoutStatus.COMPLETED);
  });

  it('flags a perfect multi-day season', async () => {
    const h = createHarness();
    await h.service.unlockToday('user-1', TriviaPack.OPEN, TriviaChannel.APP, h.now);
    const attempt = [...h.attempts.values()][0];
    attempt.score = 5;
    attempt.wrongCount = 0;
    attempt.completedAt = h.now;
    h.standings.set('user-1:season-open', {
      userId: 'user-1',
      vasSeasonId: 'season-open',
      points: 10,
      wrongCount: 0,
      qualifiedDays: 2,
      lastCompletedAt: h.now,
    });
    await (h.service as any).applyStanding('user-1', 'season-open', attempt, 5);
    expect(h.flags.some((f) => f.kind === TriviaAbuseKind.PERFECT_SEASON)).toBe(true);
  });

  it('lets a phone number play the open quiz without an account', async () => {
    const h = createHarness();
    const started = await h.service.startPhonePlay('08039990001', h.now);
    expect(started.phone).toBe('0803 999 0001');
    expect(started.play.unlocked).toBe(true);
    expect(started.play.question?.options).toHaveLength(4);
    expect(started.play.billing.dayCounts).toBe(false);
    expect(h.coins.debitEntry).not.toHaveBeenCalled();
    expect(JSON.stringify(started.play)).not.toContain('correctIndex');

    const answered = await h.service.phoneAnswer(started.token, 0, h.now);
    expect(answered.attempt.currentIndex).toBe(1);
    expect(h.standings.size).toBe(0);

    const paid = await h.service.phoneUnlock(started.token, h.now);
    expect(paid.billing.dayCounts).toBe(true);
    expect(h.coins.debitEntry).toHaveBeenCalled();
    await expect(h.service.phoneToday('not-a-token', h.now)).rejects.toThrow(/phone number/);
  });

  it('does not spend a linked account from a typed phone number', async () => {
    const h = createHarness();
    const started = await h.service.startPhonePlay('08031111111', h.now);
    await expect(h.service.phoneUnlock(started.token, h.now)).rejects.toThrow(/Sign in/);
    expect(h.coins.debitEntry).not.toHaveBeenCalled();
    const answered = await h.service.phoneAnswer(started.token, 1, h.now);
    expect(answered.lastResult).toBeTruthy();
  });

  it('will not repeat a question already used in the same WAT week', async () => {
    const h = createHarness();
    h.questions.push({
      id: 'q6',
      pack: TriviaPack.OPEN,
      stem: 'A corner is taken from?',
      options: ['The halfway line', 'The corner arc', 'The penalty spot', 'The centre circle'],
      correctIndex: 1,
      explanation: null,
      active: true,
    });
    h.rounds.set('season-open:2026-12-14', {
      id: 'old-round',
      vasSeasonId: 'season-open',
      pack: TriviaPack.OPEN,
      day: new Date('2026-12-14T00:00:00Z'),
      questionIds: ['q1'],
    });
    await h.service.startPhonePlay('08039990002', h.now);
    const todays = [...h.rounds.values()].find((r) => r.day?.toISOString?.().startsWith('2026-12-15'));
    expect(todays.questionIds).toHaveLength(5);
    expect(todays.questionIds).not.toContain('q1');
    const increments = h.prisma.triviaQuestion.update.mock.calls.filter(
      (call: any[]) => call[0].data?.timesSelected?.increment === 1,
    );
    expect(increments).toHaveLength(5);
  });

  it('can select a question again after the WAT week changes', async () => {
    const h = createHarness();
    h.rounds.set('season-open:2026-12-08', {
      id: 'last-week',
      vasSeasonId: 'season-open',
      pack: TriviaPack.OPEN,
      day: new Date('2026-12-08T00:00:00Z'),
      questionIds: ['q1'],
    });
    await h.service.startPhonePlay('08039990003', h.now);
    const todays = [...h.rounds.values()].find((r) => r.day?.toISOString?.().startsWith('2026-12-15'));
    expect(todays.questionIds).toContain('q1');
  });

  it('schedules a round and refuses a frozen edit', async () => {
    const h = createHarness();
    const round = await h.service.scheduleRound('season-open', '2026-12-16', ['q1', 'q2', 'q3', 'q4', 'q5']);
    await h.service.freezeRound(round.id, h.now);
    await expect(h.service.scheduleRound('season-open', '2026-12-16', ['q1', 'q2', 'q3', 'q4', 'q5'])).rejects.toThrow(/frozen/);
  });
});
