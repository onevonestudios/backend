import { PrismaService } from '../../src/database/prisma.service';
import { SkillTier, LeagueStatus, SeasonStatus, VerificationStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const TIER_FLOORS: Record<SkillTier, number> = {
  BEGINNER: 0,
  INTERMEDIATE: 201,
  ADVANCED: 501,
  ELITE: 1501,
};

/** Mirror of `auth.helper.ts#TEST_BCRYPT_ROUNDS`. See that file for rationale. */
const TEST_BCRYPT_ROUNDS = 4;

function futureDate(daysFromNow: number) {
  return new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000);
}

export async function cleanDatabase(prisma: PrismaService) {
  // Truncate everything in public schema for isolation.
  // Avoid touching Prisma's internal migration tracking tables.
  await prisma.$executeRawUnsafe(`
    DO $$
    DECLARE tables_sql text;
    BEGIN
      SELECT string_agg(format('%I', tablename), ', ')
      INTO tables_sql
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename NOT LIKE 'prisma_%';

      IF tables_sql IS NOT NULL THEN
        EXECUTE 'TRUNCATE TABLE ' || tables_sql || ' RESTART IDENTITY CASCADE';
      END IF;
    END $$;
  `);
}

export async function seedCoreForLeaguesAndSeasons(prisma: PrismaService) {
  // Game versions required by season creation logic.
  await prisma.gameVersion.upsert({
    where: { code: 'FC25' },
    create: { code: 'FC25', name: 'FC 25', isActive: true, order: 1 },
    update: { isActive: true, name: 'FC 25' },
  });
  await prisma.gameVersion.upsert({
    where: { code: 'FC26' },
    create: { code: 'FC26', name: 'FC 26', isActive: true, order: 2 },
    update: { isActive: true, name: 'FC 26' },
  });

  await prisma.rankThreshold.upsert({
    where: { tier: SkillTier.BEGINNER },
    create: { tier: SkillTier.BEGINNER, minPoints: 0, maxPoints: 200 },
    update: { minPoints: 0, maxPoints: 200 },
  });
  await prisma.rankThreshold.upsert({
    where: { tier: SkillTier.INTERMEDIATE },
    create: { tier: SkillTier.INTERMEDIATE, minPoints: 201, maxPoints: 500 },
    update: { minPoints: 201, maxPoints: 500 },
  });
  await prisma.rankThreshold.upsert({
    where: { tier: SkillTier.ADVANCED },
    create: { tier: SkillTier.ADVANCED, minPoints: 501, maxPoints: 1500 },
    update: { minPoints: 501, maxPoints: 1500 },
  });
  await prisma.rankThreshold.upsert({
    where: { tier: SkillTier.ELITE },
    create: { tier: SkillTier.ELITE, minPoints: 1501, maxPoints: null },
    update: { minPoints: 1501, maxPoints: null },
  });

  // Division required by season creation.
  await prisma.division.upsert({
    where: { name: 'Conference' },
    create: { name: 'Conference', description: 'Test division', order: 1, isActive: true },
    update: { isActive: true, description: 'Test division' },
  });
}

export async function createLeagueForRegistration(prisma: PrismaService, userTier: SkillTier) {
  const gameVersion = await prisma.gameVersion.findUnique({ where: { code: 'FC25' } });
  const division = await prisma.division.findUnique({ where: { name: 'Conference' } });
  if (!gameVersion || !division) {
    throw new Error('Missing core seed data (game version/division)');
  }

  return prisma.league.create({
    data: {
      name: 'Test League (Registration Open)',
      divisionId: division.id,
      // Legacy flow: seasonTierId null, use `tiers` array.
      tiers: [userTier],
      gameVersion: gameVersion.code,
      platform: undefined,
      seasonStartDate: futureDate(7),
      seasonEndDate: futureDate(35),
      status: LeagueStatus.REGISTRATION_OPEN,
      maxPlayers: 20,
      entryFeeCoinsAtCreation: 0,
      grandPrizeCoinsAtCreation: 0,
      tierType: null,
      seasonId: null,
      seasonTierId: null,
      description: 'E2E test league',
      leagueSeasons: {
        create: {
          name: 'Legacy Season',
          startDate: futureDate(7),
          endDate: futureDate(35),
          status: 'UPCOMING' as SeasonStatus,
        },
      },
    } as any,
    include: { leagueSeasons: true },
  });
}

export async function createUsersWithSkillTier(
  prisma: PrismaService,
  params: { email: string; displayName: string; password: string; skillTier: SkillTier }[],
) {
  const passwordHash = (pwd: string) => bcrypt.hash(pwd, TEST_BCRYPT_ROUNDS);

  const created = [];
  for (const u of params) {
    const user = await prisma.user.create({
      data: {
        email: u.email,
        password: await passwordHash(u.password),
        emailVerified: true,
        role: 'USER',
        skillTier: u.skillTier,
        rankPointsTotal: TIER_FLOORS[u.skillTier],
        rankPointsAdjustment: TIER_FLOORS[u.skillTier],
        profile: { create: { displayName: u.displayName } },
      },
      include: { profile: true },
    });

    created.push(user);
  }

  return created;
}

