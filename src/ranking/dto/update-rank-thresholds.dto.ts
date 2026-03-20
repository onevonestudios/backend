import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { SkillTier } from '@prisma/client';

export const rankThresholdItemSchema = z.object({
  tier: z.nativeEnum(SkillTier),
  minPoints: z.number().int().min(0),
  maxPoints: z.number().int().min(0).nullable(),
});

export const updateRankThresholdsSchema = z.object({
  thresholds: z.array(rankThresholdItemSchema).length(4),
});

export class UpdateRankThresholdsDto extends createZodDto(updateRankThresholdsSchema) {}
