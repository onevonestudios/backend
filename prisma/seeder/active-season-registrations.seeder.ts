import {
  PrismaClient,
  SkillTier,
  SeasonPeriodStatus,
  LeagueStatus,
  RegistrationStatus,
  PaymentStatus,
  WalletTransactionType,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { FULL_SEASON_DISPLAY_NAMES } from './full-season.seeder';

const SKILL_TIERS: SkillTier[] = ['ELITE', 'ADVANCED', 'INTERMEDIATE', 'BEGINNER'];

/** More than 15 → at least 16 approved players per league */
const MIN_PLAYERS_PER_LEAGUE = 16;

/** Total seed users: 16 per skill tier (same 48 display names + 16 extras for BEGINNER). */
const USERS_PER_TIER = 16;

/** Defaults aligned with migration `20260319000000_add_rank_points_engine` when DB has no thresholds. */
const DEFAULT_TIER_MIN_POINTS: Record<SkillTier, number> = {
  BEGINNER: 0,
  INTERMEDIATE: 201,
  ADVANCED: 501,
  ELITE: 1501,
  CHAMPIONS: 1501,
};

function buildDisplayName(index: number): string {
  if (index < FULL_SEASON_DISPLAY_NAMES.length) {
    return FULL_SEASON_DISPLAY_NAMES[index];
  }

  return `SeedExtra${index - FULL_SEASON_DISPLAY_NAMES.length + 1}`;
}

function skillTierForUserIndex(index: number): SkillTier {
  return SKILL_TIERS[Math.floor(index / USERS_PER_TIER)]!;
}

function seedEmail(displayName: string): string {
  return `seed.${displayName.toLowerCase()}@example.com`;
}

async function loadTierMinimumPoints(
  prisma: PrismaClient,
): Promise<Record<SkillTier, number>> {
  const rows = await prisma.rankThreshold.findMany({
    select: { tier: true, minPoints: true },
  });

  const floors: Record<SkillTier, number> = { ...DEFAULT_TIER_MIN_POINTS };

  for (const row of rows) {
    floors[row.tier] = row.minPoints;
  }

  if (rows.length === 0) {
    console.log(
      'ℹ️  No rows in rank_thresholds; using bootstrap defaults (0 / 201 / 501 / 1501).\n',
    );
  } else {
    console.log(
      `📊 Rank floors from DB: ${SKILL_TIERS.map((t) => `${t}≥${floors[t]}`).join(', ')}\n`,
    );
  }

  return floors;
}

/**
 * Ensures users from the full-season name list plus extras (64 users, 16 per tier),
 * then registers them across all leagues for the active (or latest) season with
 * APPROVED status, Payment SUCCEEDED, and wallet LEAGUE_ENTRY when fees > 0.
 * Each user's rank points match the configured minimum for their skill tier.
 */
export async function seedActiveSeasonRegistrations(prisma: PrismaClient) {
  console.log('🌱 Active season registrations + payments seeder\n');

  const totalUsers = USERS_PER_TIER * SKILL_TIERS.length;
  const passwordHash = await bcrypt.hash('Password123!', 12);
  const tierMinPoints = await loadTierMinimumPoints(prisma);

  const season =
    (await prisma.season.findFirst({
      where: { status: SeasonPeriodStatus.ACTIVE },
      orderBy: { startDate: 'desc' },
    })) ??
    (await prisma.season.findFirst({
      where: { leagues: { some: {} } },
      orderBy: { startDate: 'desc' },
    }));

  if (!season) {
    console.log('⚠️  No season found. Create a season and leagues first. Skipping.');
    return;
  }

  console.log(`📅 Using season: ${season.name} (${season.id}) — period status: ${season.status}`);

  const leagues = await prisma.league.findMany({
    where: {
      seasonId: season.id,
      status: {
        notIn: [LeagueStatus.COMPLETED, LeagueStatus.CANCELLED],
      },
    },
    include: {
      seasonTier: true,
      division: true,
    },
  });

  if (leagues.length === 0) {
    console.log('⚠️  No leagues for this season. Skipping.');
    return;
  }

  console.log(`🏟  Leagues to fill: ${leagues.length}`);

  const usersByTier = new Map<SkillTier, { id: string; displayName: string }[]>();
  for (const t of SKILL_TIERS) {
    usersByTier.set(t, []);
  }

  for (let i = 0; i < totalUsers; i++) {
    const displayName = buildDisplayName(i);
    const skillTier = skillTierForUserIndex(i);
    const email = seedEmail(displayName);

    const existing = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        rankPointsCompetitive: true,
        profile: true,
      },
    });

    let userId: string;
    const floor = tierMinPoints[skillTier];

    if (existing) {
      userId = existing.id;
      if (!existing.email?.endsWith('@example.com')) {
        console.log(`⚠️  Skip non-seed email collision: ${email}`);
        continue;
      }

      await prisma.user.update({
        where: { id: userId },
        data: {
          skillTier,
          rankPointsTotal: floor,
          rankPointsAdjustment: floor - existing.rankPointsCompetitive,
        },
      });

      if (!existing.profile) {
        await prisma.profile.create({
          data: { userId, displayName },
        });
      } else if (existing.profile.displayName !== displayName) {
        await prisma.profile.update({
          where: { userId },
          data: { displayName },
        });
      }
    } else {
      const created = await prisma.user.create({
        data: {
          email,
          password: passwordHash,
          firstName: displayName.slice(0, 4),
          lastName: `Seed${i}`,
          emailVerified: true,
          skillTier,
          rankPointsTotal: floor,
          rankPointsCompetitive: 0,
          rankPointsAdjustment: floor,
          profile: { create: { displayName } },
        },
        select: { id: true },
      });
      userId = created.id;
    }

    usersByTier.get(skillTier)!.push({ id: userId, displayName });
  }

  console.log(
    `👥 Seed users ensured (per tier): ${SKILL_TIERS.map((t) => `${t}=${usersByTier.get(t)?.length ?? 0}`).join(', ')}`,
  );

  let registrationsTouched = 0;
  let paymentsTouched = 0;
  let walletTxCreated = 0;

  for (const league of leagues) {
    const leagueTier: SkillTier | null =
      league.seasonTier?.tier ?? league.tiers[0] ?? null;

    if (!leagueTier) {
      console.log(`  ⚠️  League ${league.name}: no tier; skip`);
      continue;
    }

    if (league.maxPlayers < MIN_PLAYERS_PER_LEAGUE) {
      console.log(
        `  ⚠️  League ${league.name}: maxPlayers ${league.maxPlayers} < ${MIN_PLAYERS_PER_LEAGUE}; skip`,
      );
      continue;
    }

    const entryFeeCents =
      league.entryFeeCentsAtCreation ?? league.seasonTier?.entryFeeCents ?? 0;

    const approvedCount = await prisma.leagueRegistration.count({
      where: { leagueId: league.id, status: RegistrationStatus.APPROVED },
    });

    if (approvedCount >= MIN_PLAYERS_PER_LEAGUE) {
      console.log(
        `  ℹ️  League ${league.name}: already ${approvedCount} approved (>= ${MIN_PLAYERS_PER_LEAGUE})`,
      );
      continue;
    }

    const needed = Math.min(
      MIN_PLAYERS_PER_LEAGUE - approvedCount,
      league.maxPlayers - approvedCount,
    );

    if (needed <= 0) {
      continue;
    }

    const pool = usersByTier.get(leagueTier) ?? [];
    const registeredIds = new Set(
      (
        await prisma.leagueRegistration.findMany({
          where: { leagueId: league.id },
          select: { userId: true },
        })
      ).map((r) => r.userId),
    );

    const candidates = pool.filter((u) => !registeredIds.has(u.id)).slice(0, needed);

    if (candidates.length < needed) {
      console.log(
        `  ⚠️  League ${league.name} (${leagueTier}): need ${needed} players but only ${candidates.length} available in tier pool`,
      );
    }

    for (const { id: userId } of candidates) {
      const { regCreated, payCreated, wtCreated } = await seedRegistrationPaymentWallet(
        prisma,
        league.id,
        userId,
        entryFeeCents,
      );
      if (regCreated) {
        registrationsTouched++;
      }
      if (payCreated) {
        paymentsTouched++;
      }
      walletTxCreated += wtCreated;
    }

    console.log(
      `  ✅ League ${league.name}: added up to ${candidates.length} seed registration(s) (fee ${entryFeeCents}¢)`,
    );
  }

  console.log('\n📌 Summary');
  console.log(`   Registrations updated/created: ${registrationsTouched}`);
  console.log(`   Payments created/updated: ${paymentsTouched}`);
  console.log(`   New wallet transactions: ${walletTxCreated}`);
  console.log('\n✅ Active season registrations seeder complete.\n');
}

async function seedRegistrationPaymentWallet(
  prisma: PrismaClient,
  leagueId: string,
  userId: string,
  entryFeeCents: number,
): Promise<{ regCreated: boolean; payCreated: boolean; wtCreated: number }> {
  let regCreated = false;
  let payCreated = false;
  let wtCreated = 0;

  await prisma.$transaction(async (tx) => {
    const existing = await tx.leagueRegistration.findUnique({
      where: { leagueId_userId: { leagueId, userId } },
    });

    let regId: string;

    if (existing) {
      regId = existing.id;
      if (existing.status !== RegistrationStatus.APPROVED || !existing.approvedAt) {
        await tx.leagueRegistration.update({
          where: { id: existing.id },
          data: {
            status: RegistrationStatus.APPROVED,
            approvedAt: new Date(),
          },
        });
        regCreated = true;
      }
    } else {
      const created = await tx.leagueRegistration.create({
        data: {
          leagueId,
          userId,
          status: RegistrationStatus.APPROVED,
          approvedAt: new Date(),
        },
      });
      regId = created.id;
      regCreated = true;
    }

    const existingPay = await tx.payment.findUnique({
      where: { leagueRegistrationId: regId },
    });

    if (!existingPay) {
      await tx.payment.create({
        data: {
          leagueRegistrationId: regId,
          amountCents: entryFeeCents,
          currency: 'usd',
          status: PaymentStatus.SUCCEEDED,
          paidAt: new Date(),
          stripePaymentIntentId: `seed_pi_${regId.replace(/[^a-z0-9]/gi, '').slice(0, 24)}`,
        },
      });
      payCreated = true;
    } else if (existingPay.status !== PaymentStatus.SUCCEEDED) {
      await tx.payment.update({
        where: { id: existingPay.id },
        data: {
          status: PaymentStatus.SUCCEEDED,
          paidAt: new Date(),
          amountCents: entryFeeCents,
        },
      });
      payCreated = true;
    }

    if (entryFeeCents <= 0) {
      return;
    }

    const existingEntry = await tx.walletTransaction.findFirst({
      where: {
        userId,
        type: WalletTransactionType.LEAGUE_ENTRY,
        referenceType: 'LeagueRegistration',
        referenceId: regId,
      },
    });

    if (existingEntry) {
      return;
    }

    const walletRow = await tx.userWallet.findUnique({ where: { userId } });
    let balance = walletRow?.balanceCents ?? 0;

    if (balance < entryFeeCents) {
      const topUp = entryFeeCents - balance + 100_000;
      const afterTopUp = balance + topUp;
      await tx.userWallet.upsert({
        where: { userId },
        create: { userId, balanceCents: afterTopUp },
        update: { balanceCents: afterTopUp },
      });
      await tx.walletTransaction.create({
        data: {
          userId,
          amountCents: topUp,
          type: WalletTransactionType.ADJUSTMENT,
          referenceType: 'SeedTopUp',
          referenceId: leagueId,
          balanceCentsAfter: afterTopUp,
        },
      });
      balance = afterTopUp;
      wtCreated++;
    }

    const afterDebit = balance - entryFeeCents;

    await tx.userWallet.upsert({
      where: { userId },
      create: { userId, balanceCents: afterDebit },
      update: { balanceCents: afterDebit },
    });
    await tx.walletTransaction.create({
      data: {
        userId,
        amountCents: -entryFeeCents,
        type: WalletTransactionType.LEAGUE_ENTRY,
        referenceType: 'LeagueRegistration',
        referenceId: regId,
        balanceCentsAfter: afterDebit,
      },
    });
    wtCreated++;
  });

  return { regCreated, payCreated, wtCreated: wtCreated };
}
