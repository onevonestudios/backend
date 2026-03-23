import { PrismaClient } from '@prisma/client';
import { seedAdmin } from './seeder/admin.seeder';
import { seedDivisions } from './seeder/division.seeder';
import { seedPlusAliasUsers } from './seeder/plus-alias-users.seeder';
import * as dotenv from 'dotenv';

dotenv.config();

const prisma = new PrismaClient();

void (async () => {
  console.log('[seed-deploy-dev] starting...');
  let exitCode = 0;
  try {
    await seedAdmin(prisma);
    await seedDivisions(prisma);
    await seedPlusAliasUsers(prisma);
    console.log('[seed-deploy-dev] finished OK');
  } catch (e) {
    console.error('❌ Deploy-dev seed failed:', e);
    exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
  process.exit(exitCode);
})();
