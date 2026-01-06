import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const registerLeagueSchema = z.object({
  leagueId: z.string().cuid(),
});

export class RegisterLeagueDto extends createZodDto(registerLeagueSchema) {}

