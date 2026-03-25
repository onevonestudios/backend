import { SkillTier, TierType } from '@prisma/client';

import {
  getPromotionHistoryTargetDescription,
  getPromotionEligibility,
  getRelegationEligibility,
} from './promotion-relegation.service';

describe('promotion relegation ladder helpers', () => {
  it('wraps beginner premier promotion to intermediate academy', () => {
    expect(
      getPromotionEligibility(SkillTier.BEGINNER, TierType.PREMIER),
    ).toEqual({
      skillTier: SkillTier.INTERMEDIATE,
      allowedTierTypes: [TierType.ACADEMY],
    });
  });

  it('keeps elite premier promotion at elite premier', () => {
    expect(
      getPromotionEligibility(SkillTier.ELITE, TierType.PREMIER),
    ).toEqual({
      skillTier: SkillTier.ELITE,
      allowedTierTypes: [TierType.PREMIER],
    });
  });

  it('promotes non-edge divisions within the same skill tier', () => {
    expect(
      getPromotionEligibility(SkillTier.ADVANCED, TierType.CONFERENCE),
    ).toEqual({
      skillTier: SkillTier.ADVANCED,
      allowedTierTypes: [TierType.PREMIER],
    });
  });

  it('relegates elite premier to elite conference', () => {
    expect(
      getRelegationEligibility(SkillTier.ELITE, TierType.PREMIER),
    ).toEqual({
      skillTier: SkillTier.ELITE,
      allowedTierTypes: [TierType.CONFERENCE],
    });
  });

  it('wraps elite academy relegation to advanced premier', () => {
    expect(
      getRelegationEligibility(SkillTier.ELITE, TierType.ACADEMY),
    ).toEqual({
      skillTier: SkillTier.ADVANCED,
      allowedTierTypes: [TierType.PREMIER],
    });
  });

  it('keeps beginner academy relegation at the floor', () => {
    expect(
      getRelegationEligibility(SkillTier.BEGINNER, TierType.ACADEMY),
    ).toEqual({
      skillTier: SkillTier.BEGINNER,
      allowedTierTypes: [TierType.ACADEMY],
    });
  });

  it('describes beginner premier promotion as intermediate academy', () => {
    expect(
      getPromotionHistoryTargetDescription(
        'PROMOTION',
        SkillTier.BEGINNER,
        TierType.PREMIER,
      ),
    ).toBe('Eligible for Intermediate Academy');
  });

  it('describes elite premier promotion as elite premier', () => {
    expect(
      getPromotionHistoryTargetDescription(
        'PROMOTION',
        SkillTier.ELITE,
        TierType.PREMIER,
      ),
    ).toBe('Eligible for Elite Premier');
  });

  it('describes elite academy relegation as advanced premier', () => {
    expect(
      getPromotionHistoryTargetDescription(
        'RELEGATION',
        SkillTier.ELITE,
        TierType.ACADEMY,
      ),
    ).toBe('Eligible for Advanced Premier');
  });
});
