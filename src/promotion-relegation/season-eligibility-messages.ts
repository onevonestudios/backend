import { SkillTier, TierType } from '@prisma/client';

const SKILL_LABELS: Record<SkillTier, string> = {
  ELITE: 'Elite',
  ADVANCED: 'Advanced',
  INTERMEDIATE: 'Intermediate',
  BEGINNER: 'Beginner',
};

const TYPE_LABELS: Record<TierType, string> = {
  PREMIER: 'Premier',
  CONFERENCE: 'Conference',
  REGIONAL: 'Regional',
  ACADEMY: 'Academy',
  LEAGUE: 'Champions League',
};

export function skillTierLabel(tier: SkillTier): string {
  return SKILL_LABELS[tier] ?? tier;
}

export function tierTypeLabels(types: TierType[]): string[] {
  return types.map((t) => TYPE_LABELS[t] ?? t);
}

/** Short label for UI sidebars (e.g. "Elite — Premier only"). */
export function formatEligibilityLabel(skillTier: SkillTier, allowedTierTypes: TierType[]): string {
  const tier = skillTierLabel(skillTier);
  if (allowedTierTypes.length === 0) {
    return tier;
  }
  const divisions = tierTypeLabels(allowedTierTypes).join(', ');
  const divPart = allowedTierTypes.length === 1 ? `${divisions} only` : divisions;
  return `${tier} — ${divPart}`;
}

/** Longer copy for notifications / tooltips. */
export function formatEligibilitySummary(skillTier: SkillTier, allowedTierTypes: TierType[]): string {
  const tier = skillTierLabel(skillTier);
  const divisions = tierTypeLabels(allowedTierTypes).join(', ');
  return `You may register for ${tier} leagues in the ${divisions} division${allowedTierTypes.length === 1 ? '' : 's'} this season.`;
}

export function buildRegistrationEligibilityMismatchMessage(
  eligibilitySkillTier: SkillTier,
  allowedTierTypes: TierType[],
  reason: 'tier' | 'division',
): string {
  const label = formatEligibilityLabel(eligibilitySkillTier, allowedTierTypes);
  if (reason === 'tier') {
    return `Your ladder eligibility for this season is ${label}. This league uses a different skill tier.`;
  }
  return `Your ladder eligibility for this season is ${label}. You cannot register for this division type.`;
}
