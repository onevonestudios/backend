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
exports.seedPlusAliasUsers = seedPlusAliasUsers;
const client_1 = require("@prisma/client");
const bcrypt = __importStar(require("bcrypt"));
const DEFAULT_TIER_BANDS = [
    { tier: client_1.SkillTier.INTERMEDIATE, minPoints: 201, maxPoints: 500 },
    { tier: client_1.SkillTier.ADVANCED, minPoints: 501, maxPoints: 1500 },
    { tier: client_1.SkillTier.ELITE, minPoints: 1501, maxPoints: null },
];
function randomIntInclusive(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}
async function loadTierBands(prisma) {
    const rows = await prisma.rankThreshold.findMany({
        orderBy: { minPoints: 'asc' },
        select: { tier: true, minPoints: true, maxPoints: true },
    });
    if (rows.length >= 4) {
        return rows.map((r) => ({
            tier: r.tier,
            minPoints: r.minPoints,
            maxPoints: r.maxPoints,
        }));
    }
    if (rows.length > 0) {
        console.log('⚠️  rank_thresholds incomplete; using default bands for random ranks.');
    }
    return DEFAULT_TIER_BANDS;
}
function randomRankState(bands) {
    if (bands.length === 0) {
        throw new Error('randomRankState: no tier bands');
    }
    const band = bands[Math.floor(Math.random() * bands.length)];
    const cap = band.maxPoints ?? band.minPoints + 2500;
    const rankPointsTotal = randomIntInclusive(band.minPoints, Math.max(band.minPoints, cap));
    const rankPointsCompetitive = randomIntInclusive(0, rankPointsTotal);
    const rankPointsAdjustment = rankPointsTotal - rankPointsCompetitive;
    return {
        skillTier: band.tier,
        rankPointsTotal,
        rankPointsCompetitive,
        rankPointsAdjustment,
    };
}
function bandsIntermediateOrAdvanced(allBands) {
    const eligible = allBands.filter((b) => b.tier === client_1.SkillTier.INTERMEDIATE || b.tier === client_1.SkillTier.ADVANCED);
    if (eligible.length > 0) {
        return eligible;
    }
    return DEFAULT_TIER_BANDS.filter((b) => b.tier === client_1.SkillTier.INTERMEDIATE || b.tier === client_1.SkillTier.ADVANCED);
}
const BASE_EMAILS = [
    'engchris95@gmail.com',
    'profchydon@gmail.com',
];
const ALIASES_FIRST_FROM = 1;
const ALIASES_FIRST_TO = 20;
const ALIASES_SECOND_FROM = 21;
const ALIASES_SECOND_TO = 40;
function plusAliasEmail(baseEmail, n) {
    const normalized = baseEmail.trim().toLowerCase();
    const at = normalized.indexOf('@');
    if (at === -1) {
        throw new Error(`Invalid email (missing @): ${baseEmail}`);
    }
    const local = normalized.slice(0, at);
    const domain = normalized.slice(at + 1);
    return `${local}+${n}@${domain}`;
}
async function seedPlusAliasUsers(prisma) {
    console.log('🌱 Starting plus-alias test users seeder...');
    const password = process.env.SEED_PLUS_ALIAS_USERS_PASSWORD || 'TestUser123';
    const passwordHash = await bcrypt.hash(password, 12);
    const tierBands = await loadTierBands(prisma);
    let created = 0;
    let skipped = 0;
    const batches = [
        {
            from: ALIASES_FIRST_FROM,
            to: ALIASES_FIRST_TO,
            pickRank: () => randomRankState(tierBands),
        },
        {
            from: ALIASES_SECOND_FROM,
            to: ALIASES_SECOND_TO,
            pickRank: () => randomRankState(bandsIntermediateOrAdvanced(tierBands)),
        },
    ];
    for (const base of BASE_EMAILS) {
        const prefix = base.split('@')[0] ?? 'user';
        for (const batch of batches) {
            for (let i = batch.from; i <= batch.to; i++) {
                const email = plusAliasEmail(base, i);
                const existing = await prisma.user.findUnique({
                    where: { email },
                    select: { id: true },
                });
                if (existing) {
                    skipped++;
                    continue;
                }
                const rank = batch.pickRank();
                await prisma.user.create({
                    data: {
                        email,
                        password: passwordHash,
                        firstName: 'Test',
                        lastName: `${prefix} ${i}`,
                        role: client_1.UserRole.USER,
                        emailVerified: true,
                        skillTier: rank.skillTier,
                        rankPointsTotal: rank.rankPointsTotal,
                        rankPointsCompetitive: rank.rankPointsCompetitive,
                        rankPointsAdjustment: rank.rankPointsAdjustment,
                        profile: {
                            create: {
                                displayName: `${prefix} ${i}`,
                            },
                        },
                    },
                });
                created++;
            }
        }
    }
    console.log(`✅ Plus-alias users: ${created} created, ${skipped} skipped (email already exists).`);
    if (created > 0) {
        console.log('   Password: SEED_PLUS_ALIAS_USERS_PASSWORD env or default TestUser123');
    }
}
//# sourceMappingURL=plus-alias-users.seeder.js.map
