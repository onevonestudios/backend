import { z } from 'zod';

export const createAnnouncementSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().min(1),
  scope: z.enum(['GLOBAL', 'LEAGUE']),
  leagueId: z.string().cuid().optional().nullable(),
  pinned: z.boolean().optional(),
  activeUntil: z.string().datetime().optional().nullable(),
});

export type CreateAnnouncementDto = z.infer<typeof createAnnouncementSchema>;
