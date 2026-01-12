import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { seedAdmin } from './seeder/admin.seeder';
import { seedDivisions } from './seeder/division.seeder';
import { seedPlayerStatistics } from './seeder/player-statistics.seeder';
import * as dotenv from 'dotenv';

// Load environment variables
dotenv.config();

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

async function main() {
  await seedAdmin(prisma);
  await seedDivisions(prisma);
  await seedPlayerStatistics(prisma);
}

main()
  .catch((e) => {
    console.error('❌ Error running seeders:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
