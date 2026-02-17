import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { LeagueStatus } from '@prisma/client';

export const updateLeagueSchema = z.object({
  status: z.nativeEnum(LeagueStatus).optional(),
  seasonStartDate: z.string().datetime().optional(),
  seasonEndDate: z.string().datetime().optional(),
  registrationStartDate: z.string().datetime().nullable().optional(),
  registrationEndDate: z.string().datetime().nullable().optional(),
});

export class UpdateLeagueDto extends createZodDto(updateLeagueSchema) {}
