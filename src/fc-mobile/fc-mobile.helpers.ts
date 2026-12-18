import { MobilePrizePeriodKind, Platform } from '@prisma/client';
import { watDayUtc } from '../trivia/trivia.helpers';

export const FC_MOBILE_GAME_VERSION = 'FC_MOBILE';
export const FC_MOBILE_SYSTEM_DIVISION = 'FC Mobile Daily';
export const FC_MOBILE_SYSTEM_LEAGUE = 'FC Mobile Daily (system)';
export const MOBILE_PLATFORMS: readonly Platform[] = [
  Platform.ANDROID,
  Platform.IOS,
];

/** A queued player must have polled within this window to be paired. */
export const QUEUE_HEARTBEAT_SECONDS = 30;

/** Count as online if they heartbeated within this window (client polls every 5s). */
export const PRESENCE_TTL_SECONDS = 15;

export function presenceCutoff(
  now: Date,
  ttlSeconds = PRESENCE_TTL_SECONDS,
): Date {
  return new Date(now.getTime() - ttlSeconds * 1000);
}

export const POINTS_WIN = 3;
export const POINTS_DRAW = 1;
export const POINTS_LOSS = 0;

/** Keyword and short code the player texts to bill today’s match pass via airtime. */
export const FC_MOBILE_VAS_KEYWORD = '1v1';
export const FC_MOBILE_VAS_SHORT_CODE = '2034';

export function fcMobileVasSmsInstruction(): string {
  return `SMS ${FC_MOBILE_VAS_KEYWORD} to ${FC_MOBILE_VAS_SHORT_CODE}`;
}

export const MAX_PRIZE_PLACES = 50;

export const DEFAULT_MOBILE_PLAY_CONFIG: MobilePlayConfigValues = {
  dayPassCoins: 100,
  dailyPrizeCoins: [5000, 3000, 2000, 1000, 1000, 500, 500, 500, 500, 500],
  monthlyPrizeCoins: [100_000, 50_000, 25_000],
  monthlyMinPassDays: 20,
  closeGraceHours: 24,
};

export type MobilePlayConfigValues = {
  dayPassCoins: number;
  dailyPrizeCoins: number[];
  monthlyPrizeCoins: number[];
  monthlyMinPassDays: number;
  closeGraceHours: number;
};

export type MatchOutcome = 'W' | 'D' | 'L';

export type StandingDelta = {
  points: number;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
};

export type RankableStanding = {
  userId: string;
  points: number;
  wins: number;
  goalsFor: number;
  goalsAgainst: number;
  lastPointsAt: Date | string | null;
};

export type PlannedPayout = { userId: string; place: number; coins: number };

export function isMobilePlatform(platform: Platform): boolean {
  return MOBILE_PLATFORMS.includes(platform);
}

export function todayLagos(now: Date = new Date()): Date {
  return watDayUtc(now);
}

export function dateKey(day: Date): string {
  return day.toISOString().slice(0, 10);
}

/** `YYYY-MM-DD` → the `@db.Date` value for that calendar day. */
export function dayFromKey(key: string): Date {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(key) ||
    Number.isNaN(Date.parse(`${key}T00:00:00Z`))
  ) {
    throw new Error('Date must be YYYY-MM-DD');
  }
  return new Date(`${key}T00:00:00Z`);
}

/** 1st of the month containing a `@db.Date` day. */
export function monthStartOf(day: Date): Date {
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1));
}

/** The day or month (as its `@db.Date` start) that a Lagos calendar day belongs to. */
export function periodStartFor(kind: MobilePrizePeriodKind, day: Date): Date {
  return kind === MobilePrizePeriodKind.MONTH
    ? monthStartOf(day)
    : new Date(day);
}

/** `YYYY-MM-DD` for a day; `YYYY-MM-DD` or `YYYY-MM` for a month (any day in it works). */
export function periodStartFromKey(
  kind: MobilePrizePeriodKind,
  key: string,
): Date {
  const dayKey =
    kind === MobilePrizePeriodKind.MONTH && /^\d{4}-\d{2}$/.test(key)
      ? `${key}-01`
      : key;
  return periodStartFor(kind, dayFromKey(dayKey));
}

/** First `@db.Date` after the period. */
function nextPeriodStart(kind: MobilePrizePeriodKind, start: Date): Date {
  return kind === MobilePrizePeriodKind.MONTH
    ? new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1))
    : new Date(start.getTime() + 24 * 60 * 60 * 1000);
}

/** Lagos is UTC+1 all year, so Lagos midnight of a `@db.Date` is 23:00 UTC the day before. */
function lagosMidnight(day: Date): Date {
  return new Date(day.getTime() - 60 * 60 * 1000);
}

/** Instants the period covers: [startsAt, endsAt). */
export function periodBounds(
  kind: MobilePrizePeriodKind,
  start: Date,
): { startsAt: Date; endsAt: Date } {
  return {
    startsAt: lagosMidnight(start),
    endsAt: lagosMidnight(nextPeriodStart(kind, start)),
  };
}

export function periodEndsAt(kind: MobilePrizePeriodKind, start: Date): Date {
  return periodBounds(kind, start).endsAt;
}

export function periodCloseDueAt(
  kind: MobilePrizePeriodKind,
  start: Date,
  graceHours: number,
): Date {
  return new Date(
    periodEndsAt(kind, start).getTime() + graceHours * 60 * 60 * 1000,
  );
}

/** `@db.Date` range of a month for day-pass queries: [gte, lt). */
export function monthDayRange(monthStart: Date): { gte: Date; lt: Date } {
  return {
    gte: monthStart,
    lt: nextPeriodStart(MobilePrizePeriodKind.MONTH, monthStart),
  };
}

export function daysInMonth(monthStart: Date): number {
  const { gte, lt } = monthDayRange(monthStart);
  return Math.round((lt.getTime() - gte.getTime()) / (24 * 60 * 60 * 1000));
}

/** Pass days needed for the monthly prize; never more than the month has. */
export function passDaysRequired(
  minPassDays: number,
  monthStart: Date,
): number {
  return Math.min(minPassDays, daysInMonth(monthStart));
}

export function outcomeFor(
  goalsFor: number,
  goalsAgainst: number,
): MatchOutcome {
  if (goalsFor > goalsAgainst) return 'W';
  if (goalsFor < goalsAgainst) return 'L';
  return 'D';
}

export function pointsFor(outcome: MatchOutcome): number {
  if (outcome === 'W') return POINTS_WIN;
  if (outcome === 'D') return POINTS_DRAW;
  return POINTS_LOSS;
}

/** Standing change for one player from one verified result. `sign = -1` reverses it. */
export function standingDelta(
  goalsFor: number,
  goalsAgainst: number,
  sign: 1 | -1 = 1,
): StandingDelta {
  const outcome = outcomeFor(goalsFor, goalsAgainst);
  return {
    points: sign * pointsFor(outcome),
    played: sign,
    wins: outcome === 'W' ? sign : 0,
    draws: outcome === 'D' ? sign : 0,
    losses: outcome === 'L' ? sign : 0,
    goalsFor: sign * goalsFor,
    goalsAgainst: sign * goalsAgainst,
  };
}

/** Points, then wins, then goal difference, then goals scored, then who reached the total first. */
export function compareStandings(
  a: RankableStanding,
  b: RankableStanding,
): number {
  if (b.points !== a.points) return b.points - a.points;
  if (b.wins !== a.wins) return b.wins - a.wins;
  const gdA = a.goalsFor - a.goalsAgainst;
  const gdB = b.goalsFor - b.goalsAgainst;
  if (gdB !== gdA) return gdB - gdA;
  if (b.goalsFor !== a.goalsFor) return b.goalsFor - a.goalsFor;
  const at = a.lastPointsAt
    ? new Date(a.lastPointsAt).getTime()
    : Number.POSITIVE_INFINITY;
  const bt = b.lastPointsAt
    ? new Date(b.lastPointsAt).getTime()
    : Number.POSITIVE_INFINITY;
  if (at !== bt) return at - bt;
  return a.userId.localeCompare(b.userId);
}

/** Fixed coins per place, 1st first. A lower place may not pay more than the one above it. */
export function validatePrizeCoins(coins: number[], label: string): void {
  if (coins.length === 0 || coins.length > MAX_PRIZE_PLACES) {
    throw new Error(`${label} needs between 1 and ${MAX_PRIZE_PLACES} places`);
  }
  if (coins.some((c) => !Number.isInteger(c) || c < 0)) {
    throw new Error(`${label} amounts must be whole coins, zero or more`);
  }
  if (coins.some((c, i) => i > 0 && c > coins[i - 1])) {
    throw new Error(`${label} amounts cannot increase for lower places`);
  }
}

/**
 * Ranks qualified players only and assigns prize places. Unqualified players never take a place,
 * and places without a qualified player are not paid.
 */
export function planPayouts(
  standings: RankableStanding[],
  qualifiedUserIds: Set<string>,
  prizes: number[],
): PlannedPayout[] {
  const ranked = standings
    .filter((s) => qualifiedUserIds.has(s.userId) && s.points > 0)
    .sort(compareStandings);
  const payouts: PlannedPayout[] = [];
  for (let i = 0; i < prizes.length && i < ranked.length; i++) {
    if (prizes[i] > 0) {
      payouts.push({
        userId: ranked[i].userId,
        place: i + 1,
        coins: prizes[i],
      });
    }
  }
  return payouts;
}
