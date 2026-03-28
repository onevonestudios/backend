import { MatchStatus, PrismaClient } from '@prisma/client';

import { STATUSES_ELIGIBLE_FOR_BACKFILL } from './scheduled-match-results.seeder';

/**
 * Explains why the match-results seeder may find zero rows (wrong cwd / already filled / no fixtures).
 */
export async function logScheduledMatchResultEligibilityHints(
  prisma: PrismaClient,
  leagueNameContains?: string | null,
): Promise<void> {
  const leagueWhere =
    leagueNameContains?.trim()
      ? {
          league: {
            name: { contains: leagueNameContains.trim(), mode: 'insensitive' as const },
          },
        }
      : {};

  const noResultBase = {
    ...leagueWhere,
    NOT: {
      result: {
        isNot: null,
      },
    },
  };

  const [
    statusGroups,
    eligibleWithoutResult,
    noResultScheduledOrLive,
    noResultCompleted,
    withResultButStillScheduled,
  ] = await Promise.all([
    prisma.match.groupBy({
      by: ['status'],
      _count: { id: true },
      where: leagueWhere,
    }),
    prisma.match.count({
      where: {
        ...noResultBase,
        status: { in: STATUSES_ELIGIBLE_FOR_BACKFILL },
      },
    }),
    prisma.match.count({
      where: {
        ...noResultBase,
        status: { in: [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS] },
      },
    }),
    prisma.match.count({
      where: {
        ...noResultBase,
        status: MatchStatus.COMPLETED,
      },
    }),
    prisma.match.count({
      where: {
        ...leagueWhere,
        status: { in: [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS] },
        result: { isNot: null },
      },
    }),
  ]);

  console.log('\n   Diagnostics (league filter applied if you set SEED_MATCH_RESULTS_LEAGUE_CONTAINS):');
  if (statusGroups.length === 0) {
    console.log('   • No league matches in DB for this filter (or database empty).');
    return;
  }

  const byStatus = Object.fromEntries(statusGroups.map((g) => [g.status, g._count.id])) as Record<
    string,
    number
  >;
  console.log(
    `   • Matches by status: ${Object.entries(byStatus)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ')}`,
  );
  console.log(
    `   • Eligible for seeder (SCHEDULED/IN_PROGRESS/COMPLETED, no MatchResult): ${eligibleWithoutResult}`,
  );
  if (noResultScheduledOrLive > 0 || noResultCompleted > 0) {
    console.log(
      `     — of those: SCHEDULED+IN_PROGRESS without result: ${noResultScheduledOrLive}; COMPLETED without result: ${noResultCompleted}`,
    );
  }
  if (withResultButStillScheduled > 0) {
    console.log(
      `   • SCHEDULED/IN_PROGRESS but already have a MatchResult (${withResultButStillScheduled}) — seeder skips these.`,
    );
  }
  if (
    eligibleWithoutResult === 0 &&
    ((byStatus.SCHEDULED ?? 0) + (byStatus.IN_PROGRESS ?? 0) + (byStatus.COMPLETED ?? 0) > 0)
  ) {
    console.log(
      `   • You have SCHEDULED/IN_PROGRESS/COMPLETED rows, but none are missing a MatchResult — seeder only adds results where none exist yet.`,
    );
  }
}
