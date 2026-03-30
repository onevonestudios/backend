import { PrismaClient } from '@prisma/client';
import { seedAntiCheat } from './seeder/anti-cheat.seeder';
import * as dotenv from 'dotenv';

dotenv.config();

const prisma = new PrismaClient();

(async () => {
  await seedAntiCheat(prisma);
})()
  .catch((e) => {
    console.error('❌ Anti-cheat seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
