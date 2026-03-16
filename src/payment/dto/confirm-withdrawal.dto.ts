import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const confirmWithdrawalSchema = z.object({
  otp: z.string().length(6, 'OTP must be 6 digits').regex(/^\d{6}$/, 'OTP must be 6 digits'),
});

export class ConfirmWithdrawalDto extends createZodDto(confirmWithdrawalSchema) {}
