import { z } from 'zod';

const tierFeeSchema = z.object({
  entryFeeCoins: z.number().int().min(0),
  grandPrizeCoins: z.number().int().min(0).optional(),
  currency: z.string().min(1).max(10),
});

export const createSeasonSchema = z.object({
  name: z.string().min(1).max(100),
  year: z.number().int().min(2020).max(2100),
  quarter: z.number().int().min(1).max(12),
  startDate: z.string().datetime(),
  endDate: z.string().datetime(),
  maxPlayersPerLeague: z.number().int().min(10).max(30).default(20).optional(),
  /** When set, leagues are created only for this active game version; when omitted, all active versions. */
  gameVersionCode: z.string().min(1).max(64).optional(),
  tierEntryFees: z
    .record(z.enum(['ELITE', 'ADVANCED', 'INTERMEDIATE', 'BEGINNER']), tierFeeSchema.optional())
    .optional(),
});

export type CreateSeasonDto = z.infer<typeof createSeasonSchema>;
