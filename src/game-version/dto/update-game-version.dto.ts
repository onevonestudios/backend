import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const updateGameVersionSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    order: z.number().int().min(0).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export class UpdateGameVersionDto extends createZodDto(updateGameVersionSchema) {}
