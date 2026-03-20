import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { SkillTier } from '@prisma/client';

export const setUserSkillTierSchema = z.object({
  skillTier: z.nativeEnum(SkillTier).optional(),
  rankPoints: z.number().int().min(0).optional(),
  gameVersion: z.string().optional(),
}).refine((value) => value.skillTier != null || value.rankPoints != null, {
  message: 'skillTier or rankPoints is required',
});

export class SetUserSkillTierDto extends createZodDto(setUserSkillTierSchema) {}
