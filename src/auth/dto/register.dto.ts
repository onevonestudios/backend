import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { zodEaPsnDisplayName } from '../../common/validation/ea-psn-display-name.zod';

export const registerSchema = z
  .object({
    email: z.string().email('Invalid email format'),
    password: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .regex(
        /^(?=.*[A-Za-z])(?=.*\d)/,
        'Password must contain at least one letter and one number',
      ),
    displayName: zodEaPsnDisplayName,
  })
  .strict();

export class RegisterDto extends createZodDto(registerSchema) {}
