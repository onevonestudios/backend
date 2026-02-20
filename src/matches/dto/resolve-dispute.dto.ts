import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const resolveDisputeSchema = z.object({
  status: z.enum(['RESOLVED', 'DISMISSED']),
  resolutionNotes: z.string().max(2000).optional(),
});

export type ResolveDisputeDto = z.infer<typeof resolveDisputeSchema>;
