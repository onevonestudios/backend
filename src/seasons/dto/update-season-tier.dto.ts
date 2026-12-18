import { z } from 'zod';

export const updateSeasonTierSchema = z.object({
  entryFeeCoins: z.number().int().min(0).optional(),
  grandPrizeCoins: z.number().int().min(0).optional(),
  currency: z.string().min(1).max(10).optional(),
});

export type UpdateSeasonTierDto = z.infer<typeof updateSeasonTierSchema>;
