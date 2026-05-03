import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const oauthLinkSessionSchema = z.object({
  provider: z.enum(['twitch', 'youtube', 'discord', 'ea', 'psn', 'steam']),
  redirect: z.string().url(),
});

export class OAuthLinkSessionDto extends createZodDto(oauthLinkSessionSchema) {}
