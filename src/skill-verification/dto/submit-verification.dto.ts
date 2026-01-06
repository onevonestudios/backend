import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { GameVersion } from '@prisma/client';

export const submitVerificationSchema = z.object({
  gameVersion: z.nativeEnum(GameVersion),
});

export class SubmitVerificationDto extends createZodDto(submitVerificationSchema) {}

