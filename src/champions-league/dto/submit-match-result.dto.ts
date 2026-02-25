import { z } from 'zod';

export const submitMatchResultSchema = z
  .object({
    player1Score: z.number().int().min(0),
    player2Score: z.number().int().min(0),
    winnerId: z.string().min(1),
    player1PenaltyScore: z.number().int().min(0).optional(),
    player2PenaltyScore: z.number().int().min(0).optional(),
  })
  .refine(
    (data) => {
      const p1 = data.player1PenaltyScore;
      const p2 = data.player2PenaltyScore;
      if (p1 == null && p2 == null) return true;
      return p1 != null && p2 != null;
    },
    { message: 'Provide both penalty scores or neither', path: ['player2PenaltyScore'] },
  );

export type SubmitMatchResultDto = z.infer<typeof submitMatchResultSchema>;
