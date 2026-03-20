import { z } from 'zod';

export const bulkRegenerateFixturesSchema = z.object({
  leagueIds: z.array(z.string().cuid()).min(1).max(500),
});

export type BulkRegenerateFixturesDto = z.infer<typeof bulkRegenerateFixturesSchema>;
