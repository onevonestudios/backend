import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const createDivisionSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(500).optional().nullable(),
    order: z.number().int().min(0).optional(),
  })
  .strict();

export class CreateDivisionDto extends createZodDto(createDivisionSchema) {}
