import 'reflect-metadata';

import * as path from 'node:path';
import * as dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { NestFactory } from '@nestjs/core';

import { AppModule } from '../src/app.module';
import { RankingService } from '../src/ranking/ranking.service';
import { StatisticsRecalculationService } from '../src/statistics/statistics-recalculation.service';
import { logScheduledMatchResultEligibilityHints } from './seeder/scheduled-match-results.diagnostics';
import { seedScheduledMatchResults } from './seeder/scheduled-match-results.seeder';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

function parseLimit(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '') {
    return undefined;
  }
  const n = parseInt(raw, 10);
  if (Number.isNaN(n) || n < 1) {
    return undefined;
  }
  return n;
}

async function main() {
  const prisma = new PrismaClient();

  const leagueNameContains =
    process.env.SEED_MATCH_RESULTS_LEAGUE_CONTAINS?.trim() || undefined;
  const limit = parseLimit(process.env.SEED_MATCH_RESULTS_LIMIT);

  console.log(
    '🌱 Seeding random results for SCHEDULED / IN_PROGRESS / COMPLETED league matches (no MatchResult row yet)...\n',
  );
  if (leagueNameContains) {
    console.log(`   Filter: league name contains (case-insensitive): "${leagueNameContains}"`);
  } else {
    console.log('   Filter: none (all leagues)');
  }
  if (limit) {
    console.log(`   Limit: ${limit} matches`);
  }

  const summary = await seedScheduledMatchResults(prisma, {
    leagueNameContains: leagueNameContains ?? null,
    limit,
  });

  if (summary.filledCount === 0) {
    console.log('\n✅ No eligible matches found. Nothing to do.');
    await logScheduledMatchResultEligibilityHints(prisma, leagueNameContains ?? null);
    console.log(
      '\n   Tips: run from `backend/` (or rely on `.env` next to `backend/`), generate fixtures for a league, and use a DB that still has matches without a MatchResult (SCHEDULED, IN_PROGRESS, or inconsistent COMPLETED).',
    );
    await prisma.$disconnect();
    return;
  }

  await prisma.$disconnect();

  for (const row of summary.details) {
    console.log(
      `   • [${row.mode}] ${row.leagueName} — ${row.score} (match ${row.matchId})`,
    );
  }

  console.log(`\n   Recalculating statistics for ${summary.seasonIds.length} league season(s)...`);

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  try {
    const recalc = app.get(StatisticsRecalculationService);
    const ranking = app.get(RankingService);

    for (const seasonId of summary.seasonIds) {
      await recalc.recalculateSeasonStatistics(seasonId);
    }

    if (summary.userIds.length > 0) {
      await ranking.recalculateUsersFromCompetition(summary.userIds);
    }
  } finally {
    await app.close();
  }

  console.log(`\n✅ Filled ${summary.filledCount} match result(s); standings and ranks updated.\n`);
}

main().catch((e) => {
  console.error('❌ seed-scheduled-match-results failed:', e);
  process.exit(1);
});
