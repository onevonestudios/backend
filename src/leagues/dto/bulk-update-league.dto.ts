import { z } from 'zod';
import { LeagueStatus } from '@prisma/client';

export const bulkUpdateLeagueSchema = z.object({
  leagueIds: z.array(z.string().cuid()).min(1).max(500),
  status: z.nativeEnum(LeagueStatus).optional(),
  seasonStartDate: z.string().datetime().optional(),
  seasonEndDate: z.string().datetime().optional(),
  registrationStartDate: z.string().datetime().nullable().optional(),
  registrationEndDate: z.string().datetime().nullable().optional(),
}).refine(
  (data) => {
    const hasAtLeastOne = data.status !== undefined
      || data.seasonStartDate !== undefined
      || data.seasonEndDate !== undefined
      || data.registrationStartDate !== undefined
      || data.registrationEndDate !== undefined;
    return hasAtLeastOne;
  },
  { message: 'At least one field (status, seasonStartDate, seasonEndDate, registrationStartDate, registrationEndDate) must be provided' },
);

export type BulkUpdateLeagueDto = z.infer<typeof bulkUpdateLeagueSchema>;
