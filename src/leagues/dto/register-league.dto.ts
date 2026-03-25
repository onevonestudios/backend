import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const registerLeagueSchema = z.object({
  leagueId: z.string().cuid(),
  payWithWallet: z.boolean().optional(),
  promotionalCardInstanceId: z.string().cuid().optional(),
});

export class RegisterLeagueDto extends createZodDto(registerLeagueSchema) {}

