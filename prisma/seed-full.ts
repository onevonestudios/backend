import { PrismaClient } from '@prisma/client';
import { seedFullSeason } from './seeder/full-season.seeder';
import { seedRankThresholds } from './seeder/rank-thresholds.seeder';
import * as dotenv from 'dotenv';

dotenv.config();

const prisma = new PrismaClient();

(async () => {
  await seedRankThresholds(prisma);
  await seedFullSeason(prisma);
})()
  .catch((e) => {
    console.error('❌ Full season seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
