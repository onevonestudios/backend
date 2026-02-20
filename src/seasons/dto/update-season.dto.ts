import { z } from 'zod';

export const updateSeasonSchema = z.object({
  status: z.enum(['DRAFT', 'ACTIVE', 'ENDED']),
});

export type UpdateSeasonDto = z.infer<typeof updateSeasonSchema>;
