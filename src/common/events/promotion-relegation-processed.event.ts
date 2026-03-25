import { SkillTier, TierType } from '@prisma/client';

export type PromotionRelegationEligibilityPayload = {
  forSeasonId: string;
  forSeasonName: string;
  skillTier: SkillTier;
  allowedTierTypes: TierType[];
};

export class PromotionRelegationProcessedEvent {
  constructor(
    public readonly userId: string,
    public readonly email: string | null,
    public readonly type: 'promotion' | 'relegation',
    public readonly leagueName: string,
    public readonly currentPlacementLabel: string | null = null,
    public readonly eligibility: PromotionRelegationEligibilityPayload | null = null,
    public readonly nextPlacementLabel: string | null = null,
  ) {}
}
