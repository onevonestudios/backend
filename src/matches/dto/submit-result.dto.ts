import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const submitResultSchema = z.object({
  matchId: z.string().cuid(),
  player1Score: z.coerce.number().int().min(0),
  player2Score: z.coerce.number().int().min(0),
});

export class SubmitResultDto extends createZodDto(submitResultSchema) {}

