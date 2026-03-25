import { randomBytes } from 'crypto';
import { SkillTier, TierType } from '@prisma/client';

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

export function nextTierType(current: TierType): TierType {
  const i = TIER_TYPE_ORDER.indexOf(current);
  return i < TIER_TYPE_ORDER.length - 1 ? TIER_TYPE_ORDER[i + 1]! : current;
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
    return { skillTier: leagueSkillTier, tierType: 'PREMIER' };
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
