import { PrismaClient } from '@prisma/client';
import { seedAdmin } from './seeder/admin.seeder';
import { seedPlusAliasUsers } from './seeder/plus-alias-users.seeder';
import { seedDivisions } from './seeder/division.seeder';
import { seedGameVersions } from './seeder/game-versions.seeder';
import { seedRankThresholds } from './seeder/rank-thresholds.seeder';
import { seedPromotionalCards } from './seeder/promotional-cards.seeder';
import { seedSeasons } from './seeder/season.seeder';
import { seedPlayerStatistics } from './seeder/player-statistics.seeder';
import * as dotenv from 'dotenv';

// Load environment variables
dotenv.config();

const prisma = new PrismaClient();

async function main() {
  // await seedGameVersions(prisma);
  // await seedRankThresholds(prisma);
  // await seedAdmin(prisma);
  // await seedPlusAliasUsers(prisma);
  // await seedDivisions(prisma);
  await seedPromotionalCards(prisma);
  // await seedSeasons(prisma);
  // await seedPlayerStatistics(prisma);
}

main()
  .catch((e) => {
    console.error('❌ Error running seeders:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
