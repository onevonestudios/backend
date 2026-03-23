import { PrismaClient } from '@prisma/client';
import { seedPlusAliasUsers } from './seeder/plus-alias-users.seeder';
import * as dotenv from 'dotenv';

dotenv.config();

const prisma = new PrismaClient();

seedPlusAliasUsers(prisma)
  .catch((e) => {
    console.error('❌ Plus-alias users seeder failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
