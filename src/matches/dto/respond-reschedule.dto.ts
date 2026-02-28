import { z } from 'zod';

export const respondRescheduleSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  rejectionReason: z.string().max(500).optional(),
});

export type RespondRescheduleDto = z.infer<typeof respondRescheduleSchema>;
