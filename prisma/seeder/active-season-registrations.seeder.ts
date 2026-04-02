import {
  PrismaClient,
  SkillTier,
  SeasonPeriodStatus,
  LeagueStatus,
  RegistrationStatus,
  PaymentStatus,
  WalletTransactionType,
} from '@prisma/client';
import { PLUS_ALIAS_SEED_BASE_EMAILS } from './gmail-seed-bases.constants';

const SKILL_TIERS: SkillTier[] = [
  'ELITE',
  'ADVANCED',
  'INTERMEDIATE',
  'BEGINNER',
];

/** More than 15 → at least 16 approved players per league */
const MIN_PLAYERS_PER_LEAGUE = 16;

/**
 * Base Gmail: local part has no "+", e.g. engchris95@gmail.com
 */
const GMAIL_BASE_ADDRESS = /^[^@+]+@gmail\.com$/i;

/**
 * Plus-alias: local+<one-or-more-digits>@gmail.com (same inbox as local@gmail.com).
 */
const GMAIL_PLUS_NUMERIC_ALIAS = /^[^@]+\+\d+@gmail\.com$/i;

/** Defaults aligned with migration `20260319000000_add_rank_points_engine` when DB has no thresholds. */
const DEFAULT_TIER_MIN_POINTS: Record<SkillTier, number> = {
  BEGINNER: 0,
  INTERMEDIATE: 201,
  ADVANCED: 501,
  ELITE: 1501,
};

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True if email is exactly base@gmail.com (no + in local). */
function isGmailBaseShape(email: string): boolean {
  return GMAIL_BASE_ADDRESS.test(email.trim());
}

/** True if email is local+<digits>@gmail.com. */
function isGmailPlusNumericAliasShape(email: string): boolean {
  return GMAIL_PLUS_NUMERIC_ALIAS.test(email.trim());
}

/**
 * True if normalized email is local+<digits>@domain for this base (same local + domain as base).
 */
function isNumericPlusAliasOfBase(
  emailNorm: string,
  baseNorm: string,
): boolean {
  const at = baseNorm.indexOf('@');
  if (at === -1) {
    return false;
  }
  const local = baseNorm.slice(0, at);
  const domain = baseNorm.slice(at + 1);
  const re = new RegExp(
    `^${escapeRegex(local)}\\+\\d+@${escapeRegex(domain)}$`,
    'i',
  );
  return re.test(emailNorm);
}

function getEffectiveSeedGmailBases(): string[] {
  const env = process.env.ACTIVE_SEED_GMAIL_BASE?.trim();
  if (env) {
    return env
      .split(',')
      .map((s) => normalizeEmail(s))
      .filter(Boolean);
  }
  return PLUS_ALIAS_SEED_BASE_EMAILS.map((b) => normalizeEmail(b));
}

/**
 * Matches either a base address (name@gmail.com, no +) or local+<digits>@gmail.com,
 * and must belong to one of the configured seed bases (env or plus-alias defaults).
 */
function matchesActiveSeedGmailFamily(email: string, bases: string[]): boolean {
  const e = normalizeEmail(email);
  if (!e.endsWith('@gmail.com')) {
    return false;
  }
  const shapeOk =
    isGmailBaseShape(email) || isGmailPlusNumericAliasShape(email);
  if (!shapeOk) {
    return false;
  }
  for (const base of bases) {
    const b = normalizeEmail(base);
    if (e === b) {
      return true;
    }
    if (isNumericPlusAliasOfBase(e, b)) {
      return true;
    }
  }
  return false;
}

function displayNameForActiveSeedUser(
  email: string,
  existing: string | null | undefined,
): string {
  if (existing?.trim()) {
    return existing;
  }
  const local = email.split('@')[0] ?? 'player';
  return local.replace(/\+/g, ' ');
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
 * Uses only existing users whose email is either `base@gmail.com` (no + in local) or
 * `local+<one-or-more-digits>@gmail.com`, for configured bases (ACTIVE_SEED_GMAIL_BASE comma-separated,
 * or defaults from gmail-seed-bases.constants).
 * Syncs rank floors, then registers across leagues (APPROVED, payment, wallet as before).
 */
export async function seedActiveSeasonRegistrations(prisma: PrismaClient) {
  console.log(
    '🌱 Active season registrations + payments seeder (Gmail base or +N aliases from DB only)\n',
  );

  const seedBases = getEffectiveSeedGmailBases();
  console.log(
    `📧 Seed Gmail bases (${process.env.ACTIVE_SEED_GMAIL_BASE?.trim() ? 'ACTIVE_SEED_GMAIL_BASE' : 'defaults'}): ${seedBases.join(', ')}\n`,
  );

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
    console.log(
      '⚠️  No season found. Create a season and leagues first. Skipping.',
    );
    return;
  }

  console.log(
    `📅 Using season: ${season.name} (${season.id}) — period status: ${season.status}`,
  );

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

  const gmailRows = await prisma.user.findMany({
    where: { email: { contains: '@gmail.com' } },
    select: {
      id: true,
      email: true,
      skillTier: true,
      rankPointsCompetitive: true,
      profile: { select: { displayName: true } },
    },
  });

  const candidates = gmailRows
    .filter(
      (u): u is typeof u & { email: string } =>
        u.email != null && matchesActiveSeedGmailFamily(u.email, seedBases),
    )
    .sort((a, b) =>
      a.email.localeCompare(b.email, undefined, { sensitivity: 'base' }),
    );

  if (candidates.length === 0) {
    console.log(
      '⚠️  No users found for seed bases (base@gmail.com or local+<digits>@gmail.com). Create users or adjust ACTIVE_SEED_GMAIL_BASE. Skipping registrations.',
    );
    return;
  }

  const usersByTier = new Map<
    SkillTier,
    { id: string; displayName: string }[]
  >();
  for (const t of SKILL_TIERS) {
    usersByTier.set(t, []);
  }

  for (const row of candidates) {
    const skillTier = row.skillTier;
    const floor = tierMinPoints[skillTier];
    const displayName = displayNameForActiveSeedUser(
      row.email,
      row.profile?.displayName,
    );

    await prisma.user.update({
      where: { id: row.id },
      data: {
        rankPointsTotal: floor,
        rankPointsAdjustment: floor - row.rankPointsCompetitive,
      },
    });

    if (!row.profile) {
      await prisma.profile.create({
        data: { userId: row.id, displayName },
      });
    }

    usersByTier.get(skillTier)!.push({ id: row.id, displayName });
  }

  console.log(
    `👥 Gmail +N pool (per tier): ${SKILL_TIERS.map((t) => `${t}=${usersByTier.get(t)?.length ?? 0}`).join(', ')} (${candidates.length} users total)`,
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

    const candidates = pool
      .filter((u) => !registeredIds.has(u.id))
      .slice(0, needed);

    if (candidates.length < needed) {
      console.log(
        `  ⚠️  League ${league.name} (${leagueTier}): need ${needed} players but only ${candidates.length} available in tier pool`,
      );
    }

    for (const { id: userId } of candidates) {
      const { regCreated, payCreated, wtCreated } =
        await seedRegistrationPaymentWallet(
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
      if (
        existing.status !== RegistrationStatus.APPROVED ||
        !existing.approvedAt
      ) {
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
