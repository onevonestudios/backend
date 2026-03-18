import { PrismaService } from '../../src/database/prisma.service';
import { SkillTier, LeagueStatus, SeasonStatus, VerificationStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';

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
      entryFeeCentsAtCreation: 0,
      grandPrizeCentsAtCreation: 0,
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
  const passwordHash = (pwd: string) => bcrypt.hash(pwd, 12);

  const created = [];
  for (const u of params) {
    const user = await prisma.user.create({
      data: {
        email: u.email,
        password: await passwordHash(u.password),
        emailVerified: true,
        role: 'USER',
        profile: { create: { displayName: u.displayName } },
      },
      include: { profile: true },
    });

    // Ensure required approved skill verification record exists.
    await prisma.skillVerification.create({
      data: {
        userId: user.id,
        gameVersion: 'FC25',
        screenshotUrl: 'default-skill',
        status: VerificationStatus.APPROVED,
        skillTier: u.skillTier,
        adminNotes: 'E2E approved',
        reviewedAt: new Date(),
      },
    });

    created.push(user);
  }

  return created;
}

