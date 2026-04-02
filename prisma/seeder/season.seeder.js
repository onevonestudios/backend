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
exports.seedSeasons = seedSeasons;
const client_1 = require("@prisma/client");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const yaml = __importStar(require("js-yaml"));
const SKILL_TIERS = ['ELITE', 'ADVANCED', 'INTERMEDIATE', 'BEGINNER'];
async function seedSeasons(prisma) {
    console.log('🌱 Starting seasons seeder...');
    const dataPath = path.join(__dirname, 'seasons.yaml');
    if (!fs.existsSync(dataPath)) {
        console.log('⚠️  seasons.yaml not found. Skipping season seed.');
        return;
    }
    const fileContent = fs.readFileSync(dataPath, 'utf8');
    const data = yaml.load(fileContent);
    if (!data?.seasons || !Array.isArray(data.seasons)) {
        console.log('⚠️  Invalid seasons.yaml structure. Skipping.');
        return;
    }
    const divisions = await prisma.division.findMany({ orderBy: { order: 'asc' } });
    const activeGameVersions = await prisma.gameVersion
        .findMany({
        where: { isActive: true },
        orderBy: [{ order: 'asc' }, { code: 'asc' }],
        select: { code: true },
    })
        .then((rows) => rows.map((r) => r.code));
    if (divisions.length === 0) {
        console.log('⚠️  No divisions found. Run division seeder first. Skipping seasons.');
        return;
    }
    if (activeGameVersions.length === 0) {
        console.log('⚠️  No active game versions found. Run migration first. Skipping seasons.');
        return;
    }
    let created = 0;
    for (const dto of data.seasons) {
        const existing = await prisma.season.findUnique({
            where: { year_quarter: { year: dto.year, quarter: dto.quarter } },
        });
        if (existing) {
            console.log(`  ℹ️  Season ${dto.name} already exists. Skipping.`);
            continue;
        }
        const startDate = new Date(dto.startDate);
        const endDate = new Date(dto.endDate);
        const defaultFee = { entryFeeCents: 0, currency: 'USD' };
        const tierFees = dto.tierEntryFees ?? {};
        const season = await prisma.season.create({
            data: {
                name: dto.name,
                year: dto.year,
                quarter: dto.quarter,
                startDate,
                endDate,
                status: client_1.SeasonPeriodStatus.DRAFT,
                tiers: {
                    create: SKILL_TIERS.map((tier) => {
                        const fee = tierFees[tier] ?? defaultFee;
                        return {
                            tier,
                            entryFeeCents: fee.entryFeeCents,
                            currency: fee.currency,
                        };
                    }),
                },
            },
            include: { tiers: true },
        });
        for (const seasonTier of season.tiers) {
            for (const division of divisions) {
                for (const gameVersion of activeGameVersions) {
                    const name = `${season.name} - ${division.name} (${gameVersion})`;
                    await prisma.league.create({
                        data: {
                            name,
                            divisionId: division.id,
                            seasonTierId: seasonTier.id,
                            seasonId: season.id,
                            tiers: [seasonTier.tier],
                            gameVersion,
                            seasonStartDate: startDate,
                            seasonEndDate: endDate,
                            status: client_1.LeagueStatus.DRAFT,
                            maxPlayers: 20,
                            leagueSeasons: {
                                create: {
                                    name: season.name,
                                    startDate,
                                    endDate,
                                    status: client_1.SeasonStatus.UPCOMING,
                                },
                            },
                        },
                    });
                }
            }
        }
        created++;
        console.log(`  ✅ Created season: ${dto.name} with tiers and division leagues (DRAFT).`);
    }
    console.log(`✅ Seasons seeder complete. Created ${created} season(s).`);
}
//# sourceMappingURL=season.seeder.js.map