import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { VerificationStatus, SkillTier } from '@prisma/client';

export const reviewVerificationSchema = z.object({
  status: z.nativeEnum(VerificationStatus),
  skillTier: z.nativeEnum(SkillTier).optional(),
  rankPoints: z.number().int().min(0).optional(),
  adminNotes: z.string().max(1000).optional(),
});

export class ReviewVerificationDto extends createZodDto(reviewVerificationSchema) {}

