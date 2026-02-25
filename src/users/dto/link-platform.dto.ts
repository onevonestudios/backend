import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { Platform } from '@prisma/client';

export const linkPlatformSchema = z.object({
  platform: z.nativeEnum(Platform),
  platformId: z.string().min(1, 'Platform ID is required'),
  gameVersion: z.string().min(1, 'Game version code is required'),
});

export class LinkPlatformDto extends createZodDto(linkPlatformSchema) {}

