import { z } from 'zod';
import { MatchAvailabilityStatus } from '@prisma/client';

export const setAvailabilitySchema = z.object({
  status: z.nativeEnum(MatchAvailabilityStatus),
  note: z.string().trim().max(280).optional().nullable(),
});

export type SetAvailabilityDto = z.infer<typeof setAvailabilitySchema>;
