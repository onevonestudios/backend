import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const oauthExchangeSchema = z.object({
  code: z.string().min(1, 'Code is required'),
});

export class OAuthExchangeDto extends createZodDto(oauthExchangeSchema) {}
