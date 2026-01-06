import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Reset token is required'),
  password: z.string().min(8, 'Password must be at least 8 characters').regex(
    /^(?=.*[A-Za-z])(?=.*\d)/,
    'Password must contain at least one letter and one number',
  ),
});

export class ResetPasswordDto extends createZodDto(resetPasswordSchema) {}

