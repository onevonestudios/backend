import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const registerSchema = z.object({
  email: z.string().email('Invalid email format'),
  password: z.string().min(8, 'Password must be at least 8 characters').regex(
    /^(?=.*[A-Za-z])(?=.*\d)/,
    'Password must contain at least one letter and one number',
  ),
  displayName: z.string().min(2, 'Display name must be at least 2 characters').max(50),
}).strict();

export class RegisterDto extends createZodDto(registerSchema) {}

