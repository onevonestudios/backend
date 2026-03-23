import { PrismaClient } from '@prisma/client';
import { seedAdmin } from './seeder/admin.seeder';
import * as dotenv from 'dotenv';

dotenv.config();

const prisma = new PrismaClient();

seedAdmin(prisma)
  .catch((e) => {
    console.error('❌ Admin seeder failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
