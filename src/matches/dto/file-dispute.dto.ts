import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const fileDisputeSchema = z.object({
  matchResultId: z.string().cuid(),
  reason: z.string().min(10).max(1000),
});

export class FileDisputeDto extends createZodDto(fileDisputeSchema) {}

