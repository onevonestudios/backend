/**
 * Dev/local utility: shift seasons, leagues, league_seasons, and matches so fixtures
 * land 2 days from today (in Africa/Lagos) with sensible statuses and match times.
 *
 * Usage (from backend/ or Docker WORKDIR /app):
 *   bun run script:reschedule-seasons
 *   bun ./scripts/reschedule-seasons-leagues-matches.ts
 *   DRY_RUN=1 bun ./scripts/reschedule-seasons-leagues-matches.ts
 *
 *   Docker (backend-dev): do not use `bun run scripts/...` — that looks up a
 *   package.json script *name*, not a file. Use one of the commands above, e.g.:
 *   docker exec -it backend-dev sh -c "cd /app && bun run script:reschedule-seasons"
 *
 *   Legacy: npx ts-node scripts/reschedule-seasons-leagues-matches.ts
 *
 * Updates (target day = today + DAYS_AHEAD, in Africa/Lagos):
 * - seasons: status ACTIVE, startDate = now, endDate = end of the target day (Africa/Lagos)
 * - leagues: status IN_PROGRESS, seasonStartDate = now, seasonEndDate = end of the target day (Lagos)
 * - league_seasons: status IN_PROGRESS, same date range
 * - matches: status SCHEDULED, spread on :00/:15/:30/:45 in Africa/Lagos across the target day
 *   (from 00:00 through (league end − 10m), floored to quarter).
 *
 * Quarter hours are computed in Lagos (not UTC); Nigeria uses WAT (UTC+1) year-round.
 */

import 'dotenv/config';

import {
  PrismaClient,
  LeagueStatus,
  MatchStatus,
  SeasonPeriodStatus,
  SeasonStatus,
} from '@prisma/client';

const prisma = new PrismaClient();

/** All calendar / quarter-hour math for this script uses this IANA zone. */
const SCHEDULE_TZ = 'Africa/Lagos';

const QUARTER_MS = 15 * 60 * 1000;

/** Schedule fixtures this many Lagos days ahead of today. 0 = today, 2 = day after tomorrow. */
const DAYS_AHEAD = 2;

/**
 * Nigeria (Lagos) is WAT = UTC+1 with no DST. Maps Lagos wall time to UTC instant.
 */
function lagosWallToUtc(
  y: number,
  M: number,
  d: number,
  h: number,
  m: number,
  s: number,
  ms: number,
): Date {
  return new Date(Date.UTC(y, M - 1, d, h - 1, m, s, ms));
}

function getZonedParts(d: Date, timeZone: string): {
  y: number;
  M: number;
  d: number;
  h: number;
  m: number;
  s: number;
} {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const p = f.formatToParts(d);
  const g = (t: string) => parseInt(p.find((x) => x.type === t)?.value ?? '0', 10);
  return { y: g('year'), M: g('month'), d: g('day'), h: g('hour'), m: g('minute'), s: g('second') };
}

function lagosMidnightOn(d: Date): Date {
  const p = getZonedParts(d, SCHEDULE_TZ);
  return lagosWallToUtc(p.y, p.M, p.d, 0, 0, 0, 0);
}

/** 23:59:59.999 on the same Lagos calendar day as `ref`. */
function endOfZonedDay(ref: Date): Date {
  const p = getZonedParts(ref, SCHEDULE_TZ);
  return lagosWallToUtc(p.y, p.M, p.d, 23, 59, 59, 999);
}

/** Lagos 00:00:00.000 on the day `days` after `ref`'s Lagos day (Date.UTC normalizes overflow). */
function lagosDayStartPlus(ref: Date, days: number): Date {
  const p = getZonedParts(ref, SCHEDULE_TZ);
  return lagosWallToUtc(p.y, p.M, p.d + days, 0, 0, 0, 0);
}

/** Lagos 23:59:59.999 on the day `days` after `ref`'s Lagos day. */
function lagosDayEndPlus(ref: Date, days: number): Date {
  return endOfZonedDay(lagosDayStartPlus(ref, days));
}

function addMinutes(d: Date, minutes: number): Date {
  return new Date(d.getTime() + minutes * 60 * 1000);
}

/** Next :00 / :15 / :30 / :45 on or after `d` in SCHEDULE_TZ. */
function ceilToQuarterHourZoned(d: Date): Date {
  const start = lagosMidnightOn(d).getTime();
  const delta = d.getTime() - start;
  const ceiled = Math.ceil(delta / QUARTER_MS) * QUARTER_MS;
  return new Date(start + ceiled);
}

/** Last :00 / :15 / :30 / :45 on or before `d` in SCHEDULE_TZ. */
function floorToQuarterHourZoned(d: Date): Date {
  const start = lagosMidnightOn(d).getTime();
  const delta = d.getTime() - start;
  const floored = Math.floor(delta / QUARTER_MS) * QUARTER_MS;
  return new Date(start + floored);
}

function quarterHourSlotsZoned(minInclusive: Date, maxInclusive: Date): Date[] {
  const out: Date[] = [];
  let cur = new Date(minInclusive.getTime());
  while (cur.getTime() <= maxInclusive.getTime()) {
    out.push(new Date(cur));
    cur = new Date(cur.getTime() + QUARTER_MS);
  }
  return out;
}

function shuffleInPlace<T>(arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

/** Quarter-hour kickoff slots across the target day: from `dayStart` (Lagos 00:00) through (league end − 10m). */
function buildMatchSlotsForLeague(dayStart: Date, leagueSeasonEnd: Date): Date[] {
  const firstSlot = ceilToQuarterHourZoned(dayStart);
  const latestBound = addMinutes(leagueSeasonEnd, -10);
  const latestSlot = floorToQuarterHourZoned(latestBound);

  if (firstSlot.getTime() > latestSlot.getTime()) {
    throw new Error(
      `No slot window: firstSlot ${firstSlot.toISOString()} > latestSlot ${latestSlot.toISOString()} (seasonEnd ${leagueSeasonEnd.toISOString()})`,
    );
  }

  return quarterHourSlotsZoned(firstSlot, latestSlot);
}

async function main(): Promise<void> {
  const dryRun = process.env.DRY_RUN === '1' || process.argv.includes('--dry-run');
  const now = new Date();
  const targetDayStart = lagosDayStartPlus(now, DAYS_AHEAD);
  const dayEnd = lagosDayEndPlus(now, DAYS_AHEAD);

  const sampleSlots = buildMatchSlotsForLeague(targetDayStart, dayEnd);

  const seasonCount = await prisma.season.count();
  const leagueCount = await prisma.league.count();
  const leagueSeasonCount = await prisma.leagueSeason.count();
  const matchCount = await prisma.match.count();

  console.log(
    JSON.stringify(
      {
        dryRun,
        scheduleTimeZone: SCHEDULE_TZ,
        daysAhead: DAYS_AHEAD,
        now: now.toISOString(),
        targetDayStart: targetDayStart.toISOString(),
        dayEnd: dayEnd.toISOString(),
        firstSlotExample: sampleSlots[0]?.toISOString() ?? null,
        secondSlotExample: sampleSlots[1]?.toISOString() ?? null,
        slotCountExample: sampleSlots.length,
        seasonCount,
        leagueCount,
        leagueSeasonCount,
        matchCount,
      },
      null,
      2,
    ),
  );

  if (dryRun) {
    console.log('DRY_RUN: no writes performed.');
    return;
  }

  await prisma.$transaction(async (tx) => {
    await tx.season.updateMany({
      data: {
        status: SeasonPeriodStatus.ACTIVE,
        startDate: now,
        endDate: dayEnd,
      },
    });

    await tx.league.updateMany({
      data: {
        status: LeagueStatus.IN_PROGRESS,
        seasonStartDate: now,
        seasonEndDate: dayEnd,
      },
    });

    await tx.leagueSeason.updateMany({
      data: {
        status: SeasonStatus.IN_PROGRESS,
        startDate: now,
        endDate: dayEnd,
      },
    });

    const leagues = await tx.league.findMany({
      select: { id: true, seasonEndDate: true },
    });
    const slotsByLeagueId = new Map<string, Date[]>();
    for (const L of leagues) {
      slotsByLeagueId.set(L.id, buildMatchSlotsForLeague(targetDayStart, L.seasonEndDate));
    }

    const matches = await tx.match.findMany({
      select: {
        id: true,
        leagueId: true,
      },
    });

    const matchesByLeague = new Map<string, string[]>();
    for (const m of matches) {
      const list = matchesByLeague.get(m.leagueId) ?? [];
      list.push(m.id);
      matchesByLeague.set(m.leagueId, list);
    }

    for (const [leagueId, ids] of matchesByLeague) {
      const slots = slotsByLeagueId.get(leagueId);
      if (!slots?.length) {
        throw new Error(`League ${leagueId}: missing slot window (was league deleted?)`);
      }
      const [firstSlot, ...restSlots] = slots;
      shuffleInPlace(restSlots);
      const slotPool = [firstSlot, ...restSlots];
      const sortedIds = [...ids].sort((a, b) => a.localeCompare(b));
      for (let i = 0; i < sortedIds.length; i++) {
        const scheduledDate = slotPool[i % slotPool.length];
        await tx.match.update({
          where: { id: sortedIds[i] },
          data: {
            status: MatchStatus.SCHEDULED,
            scheduledDate,
          },
        });
      }
    }
  });

  console.log('Done: seasons, leagues, league_seasons, and matches updated.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
