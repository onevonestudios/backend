"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const client_1 = require("@prisma/client");
const ranking_helpers_1 = require("../src/ranking/ranking.helpers");
const prisma = new client_1.PrismaClient();
const ORDERED_TIERS = [
    client_1.SkillTier.BEGINNER,
    client_1.SkillTier.INTERMEDIATE,
    client_1.SkillTier.ADVANCED,
    client_1.SkillTier.ELITE,
];
async function main() {
    const thresholds = await prisma.rankThreshold.findMany({
        orderBy: { minPoints: 'asc' },
    });
    if (thresholds.length !== ORDERED_TIERS.length) {
        throw new Error('Expected four configured rank thresholds before running backfill');
    }
    const thresholdFloorByTier = new Map(thresholds.map((threshold) => [threshold.tier, threshold.minPoints]));
    const users = await prisma.user.findMany({
        select: {
            id: true,
            skillTier: true,
        },
    });
    for (const user of users) {
        const [leagueStats, championsLeagueMatches] = await Promise.all([
            prisma.playerStatistics.findMany({
                where: { userId: user.id },
                select: { points: true },
            }),
            prisma.championsLeagueMatch.findMany({
                where: {
                    OR: [{ player1Id: user.id }, { player2Id: user.id }],
                    status: client_1.ChampionsLeagueMatchStatus.COMPLETED,
                    player1Score: { not: null },
                    player2Score: { not: null },
                },
                select: {
                    player1Score: true,
                    player2Score: true,
                    winnerId: true,
                },
            }),
        ]);
        const leaguePoints = leagueStats.reduce((sum, stat) => sum + stat.points, 0);
        const championsLeaguePoints = championsLeagueMatches.reduce((sum, match) => {
            if (match.player1Score == null || match.player2Score == null) {
                return sum;
            }
            if (match.player1Score === match.player2Score) {
                return sum + 1;
            }
            return match.winnerId === user.id ? sum + 3 : sum;
        }, 0);
        const competitivePoints = leaguePoints + championsLeaguePoints;
        const seededState = (0, ranking_helpers_1.buildSeededRankState)(user.skillTier, competitivePoints, {
            BEGINNER: thresholdFloorByTier.get(client_1.SkillTier.BEGINNER) ?? 0,
            INTERMEDIATE: thresholdFloorByTier.get(client_1.SkillTier.INTERMEDIATE) ?? 0,
            ADVANCED: thresholdFloorByTier.get(client_1.SkillTier.ADVANCED) ?? 0,
            ELITE: thresholdFloorByTier.get(client_1.SkillTier.ELITE) ?? 0,
        });
        await prisma.user.update({
            where: { id: user.id },
            data: seededState,
        });
    }
    console.log(`Backfilled rank points for ${users.length} users.`);
}
main()
    .catch((error) => {
    console.error(error);
    process.exit(1);
})
    .finally(async () => {
    await prisma.$disconnect();
});
//# sourceMappingURL=backfill-rank-points.js.map