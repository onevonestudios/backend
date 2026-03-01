import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const setPasswordSchema = z.object({
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(
      /^(?=.*[A-Za-z])(?=.*\d)/,
      'Password must contain at least one letter and one number',
    ),
}).strict();

export class SetPasswordDto extends createZodDto(setPasswordSchema) {}
