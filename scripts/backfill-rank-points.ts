import { PrismaClient, ChampionsLeagueMatchStatus, SkillTier } from '@prisma/client';
import { buildSeededRankState } from '../src/ranking/ranking.helpers';

const prisma = new PrismaClient();

const ORDERED_TIERS: SkillTier[] = [
  SkillTier.BEGINNER,
  SkillTier.INTERMEDIATE,
  SkillTier.ADVANCED,
  SkillTier.ELITE,
];

async function main() {
  const thresholds = await prisma.rankThreshold.findMany({
    orderBy: { minPoints: 'asc' },
  });

  if (thresholds.length !== ORDERED_TIERS.length) {
    throw new Error('Expected four configured rank thresholds before running backfill');
  }

  const thresholdFloorByTier = new Map(
    thresholds.map((threshold) => [threshold.tier, threshold.minPoints]),
  );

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
          status: ChampionsLeagueMatchStatus.COMPLETED,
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
    const seededState = buildSeededRankState(user.skillTier, competitivePoints, {
      BEGINNER: thresholdFloorByTier.get(SkillTier.BEGINNER) ?? 0,
      INTERMEDIATE: thresholdFloorByTier.get(SkillTier.INTERMEDIATE) ?? 0,
      ADVANCED: thresholdFloorByTier.get(SkillTier.ADVANCED) ?? 0,
      ELITE: thresholdFloorByTier.get(SkillTier.ELITE) ?? 0,
      CHAMPIONS: thresholdFloorByTier.get(SkillTier.ELITE) ?? 0,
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
