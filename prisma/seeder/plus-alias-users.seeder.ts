import { PrismaClient, SkillTier, UserRole } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PLUS_ALIAS_SEED_BASE_EMAILS } from './gmail-seed-bases.constants';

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
  if (bands.length === 0) {
    throw new Error('randomRankState: no tier bands');
  }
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

/** INTERMEDIATE / ADVANCED only (for +21..+40 batch). Falls back to defaults if DB bands omit them. */
function bandsIntermediateOrAdvanced(allBands: TierBand[]): TierBand[] {
  const eligible = allBands.filter(
    (b) => b.tier === SkillTier.INTERMEDIATE || b.tier === SkillTier.ADVANCED,
  );
  if (eligible.length > 0) {
    return eligible;
  }
  return DEFAULT_TIER_BANDS.filter(
    (b) => b.tier === SkillTier.INTERMEDIATE || b.tier === SkillTier.ADVANCED,
  );
}

/** First batch: +1..+20 — random skill tier from loaded bands. */
const ALIASES_FIRST_FROM = 1;
const ALIASES_FIRST_TO = 20;
/** Second batch: +21..+40 — INTERMEDIATE or ADVANCED only, 20 more per base. */
const ALIASES_SECOND_FROM = 21;
const ALIASES_SECOND_TO = 40;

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
 * Creates up to 80 users per run (idempotent):
 * - +1..+20 per base: random tier from rank_thresholds (or defaults).
 * - +21..+40 per base: INTERMEDIATE or ADVANCED only.
 * Idempotent: skips emails that already exist (no updates).
 */
export async function seedPlusAliasUsers(prisma: PrismaClient) {
  console.log('🌱 Starting plus-alias test users seeder...');

  const password =
    process.env.SEED_PLUS_ALIAS_USERS_PASSWORD || 'TestUser123';
  const passwordHash = await bcrypt.hash(password, 12);
  const tierBands = await loadTierBands(prisma);

  let created = 0;
  let skipped = 0;

  const batches: Array<{ from: number; to: number; pickRank: () => ReturnType<typeof randomRankState> }> =
    [
      {
        from: ALIASES_FIRST_FROM,
        to: ALIASES_FIRST_TO,
        pickRank: () => randomRankState(tierBands),
      },
      {
        from: ALIASES_SECOND_FROM,
        to: ALIASES_SECOND_TO,
        pickRank: () => randomRankState(bandsIntermediateOrAdvanced(tierBands)),
      },
    ];

  for (const base of PLUS_ALIAS_SEED_BASE_EMAILS) {
    const prefix = base.split('@')[0] ?? 'user';

    for (const batch of batches) {
      for (let i = batch.from; i <= batch.to; i++) {
        const email = plusAliasEmail(base, i);

        const existing = await prisma.user.findUnique({
          where: { email },
          select: { id: true },
        });

        if (existing) {
          skipped++;
          continue;
        }

        const rank = batch.pickRank();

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
  }

  console.log(
    `✅ Plus-alias users: ${created} created, ${skipped} skipped (email already exists).`,
  );
  if (created > 0) {
    console.log(
      '   Password: SEED_PLUS_ALIAS_USERS_PASSWORD env or default TestUser123',
    );
  }
}
