import { PrismaClient } from '@prisma/client';
import { seedActiveSeasonRegistrations } from './seeder/active-season-registrations.seeder';
import * as dotenv from 'dotenv';

dotenv.config();

const prisma = new PrismaClient();

seedActiveSeasonRegistrations(prisma)
  .catch((e) => {
    console.error('❌ Active season registrations seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
