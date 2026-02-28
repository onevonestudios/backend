import { z } from 'zod';

export const updateMatchScheduledSchema = z.object({
  scheduledDate: z.string().optional().nullable(),
});

export type UpdateMatchScheduledDto = z.infer<typeof updateMatchScheduledSchema>;
