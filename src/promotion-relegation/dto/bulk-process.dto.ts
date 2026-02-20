import { z } from 'zod';

export const bulkProcessSeasonEndSchema = z.object({
  seasonIds: z.array(z.string().cuid()).min(1).max(100),
});

export type BulkProcessSeasonEndDto = z.infer<typeof bulkProcessSeasonEndSchema>;
