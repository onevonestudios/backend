import { Injectable, BadRequestException } from '@nestjs/common';
import { SkillTier, ProofType } from '@prisma/client';

interface TierProofRequirement {
  minimumTypes: ProofType[];
  recommendedType: ProofType;
  description: string;
}

const TIER_REQUIREMENTS: Record<SkillTier, TierProofRequirement> = {
  [SkillTier.ELITE]: {
    minimumTypes: [ProofType.STREAM, ProofType.VIDEO],
    recommendedType: ProofType.STREAM,
    description: 'Elite players must submit Stream or Video proof. Screenshots are not sufficient.',
  },
  [SkillTier.ADVANCED]: {
    minimumTypes: [ProofType.VIDEO, ProofType.SCREENSHOT, ProofType.STREAM],
    recommendedType: ProofType.VIDEO,
    description: 'Advanced players should submit Video proof. Streams earn a trust bonus.',
  },
  [SkillTier.INTERMEDIATE]: {
    minimumTypes: [ProofType.SCREENSHOT, ProofType.VIDEO, ProofType.STREAM],
    recommendedType: ProofType.VIDEO,
    description: 'Intermediate players can submit any proof type. Video is recommended.',
  },
  [SkillTier.BEGINNER]: {
    minimumTypes: [ProofType.SCREENSHOT, ProofType.VIDEO, ProofType.STREAM],
    recommendedType: ProofType.SCREENSHOT,
    description: 'Beginner players can submit any proof type.',
  },
};

@Injectable()
export class ProofTierService {
  validateProofType(skillTier: SkillTier, proofType: ProofType): void {
    const req = TIER_REQUIREMENTS[skillTier];
    if (!req.minimumTypes.includes(proofType)) {
      throw new BadRequestException(
        `${proofType} is not accepted for ${skillTier} tier. ${req.description}`,
      );
    }
  }

  getRequirements(skillTier: SkillTier): TierProofRequirement {
    return TIER_REQUIREMENTS[skillTier];
  }

  getAllowedTypes(skillTier: SkillTier): ProofType[] {
    return TIER_REQUIREMENTS[skillTier].minimumTypes;
  }

  getStreamTrustBonus(skillTier: SkillTier, proofType: ProofType): number {
    if (proofType === ProofType.STREAM) {
      if (skillTier === SkillTier.ADVANCED) return 1;
      if (skillTier === SkillTier.INTERMEDIATE) return 1;
    }
    return 0;
  }
}
