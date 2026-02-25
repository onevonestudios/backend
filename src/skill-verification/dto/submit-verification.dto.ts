import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const submitVerificationSchema = z.object({
  gameVersion: z.string().min(1, 'Game version code is required'),
});

export class SubmitVerificationDto extends createZodDto(submitVerificationSchema) {}

