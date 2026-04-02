"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_RANK_THRESHOLDS = void 0;
exports.seedRankThresholds = seedRankThresholds;
const client_1 = require("@prisma/client");
exports.DEFAULT_RANK_THRESHOLDS = [
    { tier: client_1.SkillTier.BEGINNER, minPoints: 0, maxPoints: 200 },
    { tier: client_1.SkillTier.INTERMEDIATE, minPoints: 201, maxPoints: 500 },
    { tier: client_1.SkillTier.ADVANCED, minPoints: 501, maxPoints: 1500 },
    { tier: client_1.SkillTier.ELITE, minPoints: 1501, maxPoints: null },
];
async function seedRankThresholds(prisma) {
    console.log('🌱 Seeding rank thresholds...');
    for (const row of exports.DEFAULT_RANK_THRESHOLDS) {
        await prisma.rankThreshold.upsert({
            where: { tier: row.tier },
            update: { minPoints: row.minPoints, maxPoints: row.maxPoints },
            create: {
                tier: row.tier,
                minPoints: row.minPoints,
                maxPoints: row.maxPoints,
            },
        });
    }
    console.log('✅ Rank thresholds: BEGINNER → ELITE');
}
//# sourceMappingURL=rank-thresholds.seeder.js.map