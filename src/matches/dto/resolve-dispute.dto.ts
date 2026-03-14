import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const resolveDisputeSchema = z
  .object({
    status: z.enum(['RESOLVED', 'DISMISSED']),
    player1Score: z.coerce.number().int().min(0).max(20).optional(),
    player2Score: z.coerce.number().int().min(0).max(20).optional(),
    resolutionNotes: z.string().max(2000).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.status !== 'RESOLVED') {
      return;
    }

    if (data.player1Score === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['player1Score'],
        message: 'player1Score is required when resolving a dispute',
      });
    }

    if (data.player2Score === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['player2Score'],
        message: 'player2Score is required when resolving a dispute',
      });
    }
  });

export class ResolveDisputeDto extends createZodDto(resolveDisputeSchema) {}

export type ResolveDisputeDtoType = z.infer<typeof resolveDisputeSchema>;
