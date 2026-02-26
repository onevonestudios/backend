import { z } from 'zod';

export const createRescheduleRequestSchema = z.object({
  proposedScheduledDate: z.string().datetime(),
});

export type CreateRescheduleRequestDto = z.infer<typeof createRescheduleRequestSchema>;
