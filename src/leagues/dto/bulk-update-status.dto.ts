import { z } from 'zod';
import { LeagueStatus } from '@prisma/client';

export const bulkUpdateStatusSchema = z.object({
  leagueIds: z.array(z.string().cuid()).min(1).max(500),
  status: z.nativeEnum(LeagueStatus),
});

export type BulkUpdateStatusDto = z.infer<typeof bulkUpdateStatusSchema>;
