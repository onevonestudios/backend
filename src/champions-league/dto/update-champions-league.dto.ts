import { z } from 'zod';
import { ChampionsLeagueStatus } from '@prisma/client';

export const updateChampionsLeagueSchema = z.object({
  name: z.string().min(1).optional(),
  grandPrizeCents: z.number().int().min(0).optional(),
  status: z.nativeEnum(ChampionsLeagueStatus).optional(),
  startDate: z.string().optional().nullable(),
  endDate: z.string().optional().nullable(),
});

export type UpdateChampionsLeagueDto = z.infer<typeof updateChampionsLeagueSchema>;
