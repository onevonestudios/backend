import { z } from 'zod';

const skillTierEnum = z.enum(['ELITE', 'ADVANCED', 'INTERMEDIATE', 'BEGINNER']);

export const commenceChampionsLeagueSchema = z.object({
  sourceSeasonId: z.string().min(1),
  gameVersion: z.string().min(1).optional(),
  grandPrizeCents: z.number().int().min(0).default(0),
  name: z.string().min(1).optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  skillTier: skillTierEnum.optional(),
  participantUserIds: z.array(z.string().min(1)).min(2).max(16).optional(),
});

export type CommenceChampionsLeagueDto = z.infer<typeof commenceChampionsLeagueSchema>;
