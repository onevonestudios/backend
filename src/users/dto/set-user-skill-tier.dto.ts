import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { SkillTier } from '@prisma/client';

export const setUserSkillTierSchema = z.object({
  skillTier: z.nativeEnum(SkillTier),
  gameVersion: z.string().optional(),
});

export class SetUserSkillTierDto extends createZodDto(setUserSkillTierSchema) {}
