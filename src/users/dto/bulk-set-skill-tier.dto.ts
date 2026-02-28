import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { SkillTier } from '@prisma/client';

const bulkSetSkillTierSchema = z.object({
  userIds: z.array(z.string().cuid()).min(1, 'At least one user ID is required'),
  skillTier: z.nativeEnum(SkillTier),
  gameVersion: z.string().optional(),
});

export class BulkSetUserSkillTierDto extends createZodDto(bulkSetSkillTierSchema) {}
