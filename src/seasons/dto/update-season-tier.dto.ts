import { z } from 'zod';

export const updateSeasonTierSchema = z.object({
  entryFeeCents: z.number().int().min(0).optional(),
  grandPrizeCents: z.number().int().min(0).optional(),
  currency: z.string().min(1).max(10).optional(),
});

export type UpdateSeasonTierDto = z.infer<typeof updateSeasonTierSchema>;
