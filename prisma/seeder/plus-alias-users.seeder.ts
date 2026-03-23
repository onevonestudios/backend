import { PrismaClient, SkillTier, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';

type TierBand = {
  tier: SkillTier;
  minPoints: number;
  maxPoints: number | null;
};

/** Defaults aligned with test helpers / rank migration when DB has no or incomplete thresholds. */
const DEFAULT_TIER_BANDS: TierBand[] = [
  // { tier: SkillTier.BEGINNER, minPoints: 0, maxPoints: 200 },
  { tier: SkillTier.INTERMEDIATE, minPoints: 201, maxPoints: 500 },
  { tier: SkillTier.ADVANCED, minPoints: 501, maxPoints: 1500 },
  { tier: SkillTier.ELITE, minPoints: 1501, maxPoints: null },
];

function randomIntInclusive(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function loadTierBands(prisma: PrismaClient): Promise<TierBand[]> {
  const rows = await prisma.rankThreshold.findMany({
    orderBy: { minPoints: 'asc' },
    select: { tier: true, minPoints: true, maxPoints: true },
  });

  if (rows.length >= 4) {
    return rows.map((r) => ({
      tier: r.tier,
      minPoints: r.minPoints,
      maxPoints: r.maxPoints,
    }));
  }

  if (rows.length > 0) {
    console.log(
      '⚠️  rank_thresholds incomplete; using default bands for random ranks.',
    );
  }

  return DEFAULT_TIER_BANDS;
}

function randomRankState(bands: TierBand[]) {
  const band = bands[Math.floor(Math.random() * bands.length)]!;
  const cap = band.maxPoints ?? band.minPoints + 2500;
  const rankPointsTotal = randomIntInclusive(
    band.minPoints,
    Math.max(band.minPoints, cap),
  );
  const rankPointsCompetitive = randomIntInclusive(0, rankPointsTotal);
  const rankPointsAdjustment = rankPointsTotal - rankPointsCompetitive;

  return {
    skillTier: band.tier,
    rankPointsTotal,
    rankPointsCompetitive,
    rankPointsAdjustment,
  };
}

const BASE_EMAILS = [
  'engchris95@gmail.com',
  'profchydon@gmail.com',
] as const;

const ALIASES_PER_BASE = 20;

function plusAliasEmail(baseEmail: string, n: number): string {
  const normalized = baseEmail.trim().toLowerCase();
  const at = normalized.indexOf('@');
  if (at === -1) {
    throw new Error(`Invalid email (missing @): ${baseEmail}`);
  }
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  return `${local}+${n}@${domain}`;
}

/**
 * Creates up to 40 users: engchris95+1..+20 and profchydon+1..+20 @ gmail.com.
 * Idempotent: skips emails that already exist.
 */
export async function seedPlusAliasUsers(prisma: PrismaClient) {
  console.log('🌱 Starting plus-alias test users seeder...');

  const password =
    process.env.SEED_PLUS_ALIAS_USERS_PASSWORD || 'TestUser123';
  const passwordHash = await bcrypt.hash(password, 12);
  const tierBands = await loadTierBands(prisma);

  let created = 0;
  let skipped = 0;
  let passwordBackfilled = 0;

  for (const base of BASE_EMAILS) {
    const prefix = base.split('@')[0] ?? 'user';

    for (let i = 1; i <= ALIASES_PER_BASE; i++) {
      const email = plusAliasEmail(base, i);

      const existing = await prisma.user.findUnique({
        where: { email },
      });

      if (existing) {
        if (!existing.password) {
          await prisma.user.update({
            where: { id: existing.id },
            data: {
              password: passwordHash,
              emailVerified: true,
            },
          });
          passwordBackfilled++;
        } else {
          skipped++;
        }
        continue;
      }

      const rank = randomRankState(tierBands);

      await prisma.user.create({
        data: {
          email,
          password: passwordHash,
          firstName: 'Test',
          lastName: `${prefix} ${i}`,
          role: UserRole.USER,
          emailVerified: true,
          skillTier: rank.skillTier,
          rankPointsTotal: rank.rankPointsTotal,
          rankPointsCompetitive: rank.rankPointsCompetitive,
          rankPointsAdjustment: rank.rankPointsAdjustment,
          profile: {
            create: {
              displayName: `${prefix} ${i}`,
            },
          },
        },
      });
      created++;
    }
  }

  console.log(
    `✅ Plus-alias users: ${created} created, ${skipped} unchanged (already had password), ${passwordBackfilled} password backfill (OAuth/existing without password).`,
  );
  if (created > 0 || passwordBackfilled > 0) {
    console.log(
      '   Password: SEED_PLUS_ALIAS_USERS_PASSWORD env or default TestUser123',
    );
  }
}
