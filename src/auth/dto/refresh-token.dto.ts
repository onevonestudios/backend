import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';

export const refreshTokenSchema = z.object({
  /** Optional when refresh JWT is sent via HttpOnly cookie. */
  refreshToken: z.string().min(1).optional(),
});

export class RefreshTokenDto extends createZodDto(refreshTokenSchema) {}

