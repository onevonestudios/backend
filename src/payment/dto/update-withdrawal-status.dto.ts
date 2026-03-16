import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const updateWithdrawalStatusSchema = z
  .object({
    status: z.enum(['PROCESSING', 'COMPLETED', 'REJECTED']),
    rejectionReason: z.string().min(1).max(500).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.status === 'REJECTED' && (!data.rejectionReason || !data.rejectionReason.trim())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'rejectionReason is required when status is REJECTED',
        path: ['rejectionReason'],
      });
    }
  });

export class UpdateWithdrawalStatusDto extends createZodDto(updateWithdrawalStatusSchema) {}
