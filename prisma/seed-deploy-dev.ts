import { PrismaClient } from '@prisma/client';
import { seedAdmin } from './seeder/admin.seeder';
import { seedDivisions } from './seeder/division.seeder';
import { seedPlusAliasUsers } from './seeder/plus-alias-users.seeder';
import * as dotenv from 'dotenv';

dotenv.config();

const prisma = new PrismaClient();

async function main() {
  await seedAdmin(prisma);
  await seedDivisions(prisma);
  await seedPlusAliasUsers(prisma);
}

main()
  .catch((e) => {
    console.error('❌ Deploy-dev seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
