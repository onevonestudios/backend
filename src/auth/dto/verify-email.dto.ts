import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const verifyEmailSchema = z.object({
  email: z.string().email('Invalid email format'),
  otp: z.string().length(6, 'OTP must be 6 digits').regex(/^\d+$/, 'OTP must contain only digits'),
}).strict();

export class VerifyEmailDto extends createZodDto(verifyEmailSchema) {}

