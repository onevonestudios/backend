import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const adminAdjustWalletSchema = z.object({
  userId: z.string().min(1, 'userId is required'),
  amountCents: z.number().int().refine((v) => v !== 0, 'amountCents must not be zero'),
  description: z.string().min(1, 'description is required').max(500, 'description must be at most 500 characters').transform((s) => s.trim()),
});

export class AdminAdjustWalletDto extends createZodDto(adminAdjustWalletSchema) {}
