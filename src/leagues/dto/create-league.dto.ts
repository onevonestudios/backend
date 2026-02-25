import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { SkillTier, Platform } from '@prisma/client';

export const createLeagueSchema = z.object({
  name: z.string().min(2).max(100),
  tiers: z.array(z.nativeEnum(SkillTier)).min(1).max(2),
  divisionId: z.string(),
  gameVersion: z.string().min(1, 'Game version code is required'),
  platform: z.nativeEnum(Platform).optional(),
  seasonStartDate: z.string().datetime(),
  seasonEndDate: z.string().datetime(),
  registrationStartDate: z.string().datetime().optional(),
  registrationEndDate: z.string().datetime().optional(),
  maxPlayers: z.number().int().min(10).max(30).default(20),
  description: z.string().max(1000).optional(),
});

export class CreateLeagueDto extends createZodDto(createLeagueSchema) {}

