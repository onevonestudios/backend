import { randomBytes } from 'crypto';
import { SkillTier, TierType } from '@prisma/client';

/** Stable `promotional_card_catalog.id` for the Champions League pass row (ELITE · LEAGUE). */
export const CHAMPIONS_LEAGUE_CATALOG_ID = 'cl_catalog_champions_league_pass';

/**
 * Deterministic catalog primary key: `cl_catalog_<skillTier>_<tierType>` (snake segments),
 * except Champions pass which uses {@link CHAMPIONS_LEAGUE_CATALOG_ID}.
 */
export function promotionalCatalogId(skillTier: SkillTier, tierType: TierType): string {
  if (skillTier === 'ELITE' && tierType === 'LEAGUE') {
    return CHAMPIONS_LEAGUE_CATALOG_ID;
  }
  return `cl_catalog_${skillTier.toLowerCase()}_${tierType.toLowerCase()}`;
}

export const SKILL_TIER_ORDER: SkillTier[] = [
  'BEGINNER',
  'INTERMEDIATE',
  'ADVANCED',
  'ELITE',
];

export const TIER_TYPE_ORDER: TierType[] = ['ACADEMY', 'REGIONAL', 'CONFERENCE', 'PREMIER'];

/** Top 3 skill tiers that mint earned Wolf Badges at season end (excludes Beginner). */
export const EARNED_MINT_SKILL_TIERS: SkillTier[] = ['INTERMEDIATE', 'ADVANCED', 'ELITE'];

/** Top 3 divisions that mint earned cards (excludes Academy). */
export const EARNED_MINT_TIER_TYPES: TierType[] = ['CONFERENCE', 'REGIONAL', 'PREMIER'];

export function isEligibleLeagueForEarnedMint(
  leagueSkillTier: SkillTier,
  leagueTierType: TierType,
): boolean {
  return (
    EARNED_MINT_SKILL_TIERS.includes(leagueSkillTier) && EARNED_MINT_TIER_TYPES.includes(leagueTierType)
  );
}

export function skillTierIndex(t: SkillTier): number {
  return SKILL_TIER_ORDER.indexOf(t);
}

/**
 * User may apply a card only if their skill tier is at least the card's skill tier.
 * Champions League pass cards use catalog key (ELITE, LEAGUE): require Elite ladder tier, not a separate "Champions" skill tier.
 */
export function canUserApplyPromotionalCard(
  userSkillTier: SkillTier,
  cardSkillTier: SkillTier,
  cardTierType: TierType,
): boolean {
  if (cardTierType === 'LEAGUE') {
    return skillTierIndex(userSkillTier) >= skillTierIndex('ELITE');
  }
  return skillTierIndex(userSkillTier) >= skillTierIndex(cardSkillTier);
}

export function nextSkillTier(current: SkillTier): SkillTier {
  const i = SKILL_TIER_ORDER.indexOf(current);
  return i < SKILL_TIER_ORDER.length - 1 ? SKILL_TIER_ORDER[i + 1]! : current;
}

export function nextTierType(current: TierType): TierType {
  const i = TIER_TYPE_ORDER.indexOf(current);
  return i < TIER_TYPE_ORDER.length - 1 ? TIER_TYPE_ORDER[i + 1]! : current;
}

/** Exact division name → tier type (matches `Division.name` from seeders). */
export function tierTypeFromDivisionName(divisionName: string | null | undefined): TierType | null {
  if (!divisionName?.trim()) return null;
  const map: Record<string, TierType> = {
    Premier: 'PREMIER',
    Conference: 'CONFERENCE',
    Regional: 'REGIONAL',
    Academy: 'ACADEMY',
  };
  return map[divisionName.trim()] ?? null;
}

/**
 * Maps `Division.order` from league seed filenames (`01-premier` … `04-academy`) to ladder tier.
 * Smaller order = higher division (Premier).
 */
export const DIVISION_ORDER_TO_TIER_TYPE: Record<number, TierType> = {
  1: 'PREMIER',
  2: 'CONFERENCE',
  3: 'REGIONAL',
  4: 'ACADEMY',
};

export function tierTypeFromDivisionOrder(order: number | null | undefined): TierType | null {
  if (order == null || !Number.isFinite(order)) return null;
  return DIVISION_ORDER_TO_TIER_TYPE[order] ?? null;
}

/**
 * Resolve division ladder tier for a league: prefer DB `tierType`, then exact division name,
 * then `Division.order` (when loaded from DB), then substring match on division or league name
 * (legacy / incomplete data).
 */
export function resolveLeagueTierType(
  explicit: TierType | null | undefined,
  divisionName?: string | null,
  leagueName?: string | null,
  divisionOrder?: number | null,
): TierType | null {
  if (explicit) return explicit;
  const exact = tierTypeFromDivisionName(divisionName);
  if (exact) return exact;
  const fromOrder = tierTypeFromDivisionOrder(divisionOrder);
  if (fromOrder) return fromOrder;
  const fromDiv = inferTierTypeFromLooseText(divisionName);
  if (fromDiv) return fromDiv;
  return inferTierTypeFromLooseText(leagueName);
}

function inferTierTypeFromLooseText(text: string | null | undefined): TierType | null {
  if (!text?.trim()) return null;
  const t = text.toLowerCase();
  if (/\bpremier\b/.test(t)) return 'PREMIER';
  if (/\bconference\b/.test(t)) return 'CONFERENCE';
  if (/\bregional\b/.test(t)) return 'REGIONAL';
  if (/\bacademy\b/.test(t)) return 'ACADEMY';
  return null;
}

/**
 * Card minted for promoted players encodes the division/tier they are promoted *into*
 * (next division up at the same skill tier), except Elite Premier — no promotion, no card.
 */
export function promotionDestinationForCard(
  leagueTierType: TierType,
  leagueSkillTier: SkillTier,
): { skillTier: SkillTier; tierType: TierType } | null {
  if (leagueSkillTier === 'ELITE' && leagueTierType === 'PREMIER') {
    return null;
  }
  if (leagueTierType === 'PREMIER') {
    return { skillTier: nextSkillTier(leagueSkillTier), tierType: 'ACADEMY' };
  }
  return { skillTier: leagueSkillTier, tierType: nextTierType(leagueTierType) };
}

/** @deprecated Use promotionDestinationForCard */
export function promotionCardTarget(
  leagueTierType: TierType,
  leagueSkillTier: SkillTier,
): { skillTier: SkillTier; tierType: TierType } {
  const d = promotionDestinationForCard(leagueTierType, leagueSkillTier);
  if (d) return d;
  return { skillTier: leagueSkillTier, tierType: 'PREMIER' };
}

export function isElitePremierLeague(leagueSkillTier: SkillTier, leagueTierType: TierType): boolean {
  return leagueSkillTier === 'ELITE' && leagueTierType === 'PREMIER';
}

/** Lowest paid league: cannot relegate further. */
export function isIntermediateAcademyFloor(leagueSkillTier: SkillTier, leagueTierType: TierType): boolean {
  return leagueSkillTier === 'INTERMEDIATE' && leagueTierType === 'ACADEMY';
}

/** Voucher model (not used in production — Model B is eligibility-only). */
export function netEntryFeeCents(entryFeeCents: number, cardValueCents: number): number {
  return Math.max(0, entryFeeCents - Math.min(cardValueCents, entryFeeCents));
}

const VERIFICATION_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** 10-char codes like QURWQU5DRU for QR + verification. */
export function generatePromotionalCardVerificationCode(buf: Buffer): string {
  let out = '';
  for (let i = 0; i < 10; i++) {
    out += VERIFICATION_ALPHABET[buf[i]! % VERIFICATION_ALPHABET.length]!;
  }
  return out;
}

export function newPromotionalCardVerificationCode(): string {
  return generatePromotionalCardVerificationCode(randomBytes(10));
}
