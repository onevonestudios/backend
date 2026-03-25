import { MatchStatus, PrismaClient } from '@prisma/client';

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

  const [statusGroups, noResultScheduledOrLive, withResultButStillScheduled] = await Promise.all([
    prisma.match.groupBy({
      by: ['status'],
      _count: { id: true },
      where: leagueWhere,
    }),
    prisma.match.count({
      where: {
        ...leagueWhere,
        status: { in: [MatchStatus.SCHEDULED, MatchStatus.IN_PROGRESS] },
        NOT: {
          result: {
            isNot: null,
          },
        },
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
    `   • Eligible (SCHEDULED/IN_PROGRESS, no MatchResult row): ${noResultScheduledOrLive}`,
  );
  if (withResultButStillScheduled > 0) {
    console.log(
      `   • SCHEDULED/IN_PROGRESS but already have a MatchResult (${withResultButStillScheduled}) — seeder skips these.`,
    );
  }
  if (noResultScheduledOrLive === 0 && (byStatus.SCHEDULED || byStatus.IN_PROGRESS)) {
    const sched = (byStatus.SCHEDULED ?? 0) + (byStatus.IN_PROGRESS ?? 0);
    console.log(
      `   • You have ${sched} SCHEDULED/IN_PROGRESS match(es) but all already have a result — seeder only adds results where none exist yet.`,
    );
  }
}
