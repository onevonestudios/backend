import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const forgotPasswordSchema = z.object({
  email: z.string().email('Invalid email format'),
});

export class ForgotPasswordDto extends createZodDto(forgotPasswordSchema) {}

