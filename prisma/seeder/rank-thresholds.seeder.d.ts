import { PrismaClient, SkillTier } from '@prisma/client';
export declare const DEFAULT_RANK_THRESHOLDS: Array<{
    tier: SkillTier;
    minPoints: number;
    maxPoints: number | null;
}>;
export declare function seedRankThresholds(prisma: PrismaClient): Promise<void>;
