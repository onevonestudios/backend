import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const withdrawRequestSchema = z.object({
  amountCoins: z.number().int().min(1, 'amountCoins must be at least 1'),
  method: z.string().min(1, 'method is required').max(50).transform((s) => s.trim()),
  email: z.string().email('Invalid email format').transform((s) => s.trim()),
});

export class WithdrawRequestDto extends createZodDto(withdrawRequestSchema) {}
