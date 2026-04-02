"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
require("reflect-metadata");
const path = __importStar(require("node:path"));
const dotenv = __importStar(require("dotenv"));
const client_1 = require("@prisma/client");
const core_1 = require("@nestjs/core");
const app_module_1 = require("../src/app.module");
const ranking_service_1 = require("../src/ranking/ranking.service");
const statistics_recalculation_service_1 = require("../src/statistics/statistics-recalculation.service");
const scheduled_match_results_diagnostics_1 = require("./seeder/scheduled-match-results.diagnostics");
const scheduled_match_results_seeder_1 = require("./seeder/scheduled-match-results.seeder");
dotenv.config({ path: path.resolve(__dirname, '../.env') });
function parseLimit(raw) {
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
    const prisma = new client_1.PrismaClient();
    const leagueNameContains = process.env.SEED_MATCH_RESULTS_LEAGUE_CONTAINS?.trim() || undefined;
    const limit = parseLimit(process.env.SEED_MATCH_RESULTS_LIMIT);
    console.log('🌱 Seeding random results for SCHEDULED / IN_PROGRESS / COMPLETED league matches (no MatchResult row yet)...\n');
    if (leagueNameContains) {
        console.log(`   Filter: league name contains (case-insensitive): "${leagueNameContains}"`);
    }
    else {
        console.log('   Filter: none (all leagues)');
    }
    if (limit) {
        console.log(`   Limit: ${limit} matches`);
    }
    const summary = await (0, scheduled_match_results_seeder_1.seedScheduledMatchResults)(prisma, {
        leagueNameContains: leagueNameContains ?? null,
        limit,
    });
    if (summary.filledCount === 0) {
        console.log('\n✅ No eligible matches found. Nothing to do.');
        await (0, scheduled_match_results_diagnostics_1.logScheduledMatchResultEligibilityHints)(prisma, leagueNameContains ?? null);
        console.log('\n   Tips: run from `backend/` (or rely on `.env` next to `backend/`), generate fixtures for a league, and use a DB that still has matches without a MatchResult (SCHEDULED, IN_PROGRESS, or inconsistent COMPLETED).');
        await prisma.$disconnect();
        return;
    }
    await prisma.$disconnect();
    for (const row of summary.details) {
        console.log(`   • [${row.mode}] ${row.leagueName} — ${row.score} (match ${row.matchId})`);
    }
    console.log(`\n   Recalculating statistics for ${summary.seasonIds.length} league season(s)...`);
    const app = await core_1.NestFactory.createApplicationContext(app_module_1.AppModule, {
        logger: ['error', 'warn'],
    });
    try {
        const recalc = app.get(statistics_recalculation_service_1.StatisticsRecalculationService);
        const ranking = app.get(ranking_service_1.RankingService);
        for (const seasonId of summary.seasonIds) {
            await recalc.recalculateSeasonStatistics(seasonId);
        }
        if (summary.userIds.length > 0) {
            await ranking.recalculateUsersFromCompetition(summary.userIds);
        }
    }
    finally {
        await app.close();
    }
    console.log(`\n✅ Filled ${summary.filledCount} match result(s); standings and ranks updated.\n`);
}
main().catch((e) => {
    console.error('❌ seed-scheduled-match-results failed:', e);
    process.exit(1);
});
//# sourceMappingURL=seed-scheduled-match-results.js.map