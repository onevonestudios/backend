import { PrismaClient } from '@prisma/client';
import { seedFullSeason } from './seeder/full-season.seeder';
import * as dotenv from 'dotenv';

dotenv.config();

const prisma = new PrismaClient();

seedFullSeason(prisma)
  .catch((e) => {
    console.error('❌ Full season seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
