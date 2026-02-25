import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

const codeRegex = /^[A-Za-z0-9]+$/;

export const createGameVersionSchema = z
  .object({
    code: z.string().min(1).max(20).regex(codeRegex, 'Code must be alphanumeric'),
    name: z.string().min(1).max(100),
    order: z.number().int().min(0).optional(),
  })
  .strict();

export class CreateGameVersionDto extends createZodDto(createGameVersionSchema) {}
