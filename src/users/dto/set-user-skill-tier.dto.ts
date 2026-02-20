import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { SkillTier, GameVersion } from '@prisma/client';

export const setUserSkillTierSchema = z.object({
  skillTier: z.nativeEnum(SkillTier),
  gameVersion: z.nativeEnum(GameVersion).optional(),
});

export class SetUserSkillTierDto extends createZodDto(setUserSkillTierSchema) {}
