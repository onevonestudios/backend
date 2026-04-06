import { PrismaClient } from '@prisma/client';
import { seedActiveSeasonRegistrations } from './seeder/active-season-registrations.seeder';
import { seedRankThresholds } from './seeder/rank-thresholds.seeder';
import * as dotenv from 'dotenv';

dotenv.config();

const prisma = new PrismaClient();

(async () => {
  await seedRankThresholds(prisma);
  await seedActiveSeasonRegistrations(prisma);
})()
  .catch((e) => {
    console.error('❌ Active season registrations seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    console.log('🌱 Active season registrations seed completed.');
    await prisma.$disconnect();
  });
