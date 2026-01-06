import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const resendVerificationSchema = z.object({
  email: z.string().email('Invalid email format'),
}).strict();

export class ResendVerificationDto extends createZodDto(resendVerificationSchema) {}
