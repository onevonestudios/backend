import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const updateDivisionSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(500).optional().nullable(),
    order: z.number().int().min(0).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export class UpdateDivisionDto extends createZodDto(updateDivisionSchema) {}
