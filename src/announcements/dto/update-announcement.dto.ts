import { z } from 'zod';

export const updateAnnouncementSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  body: z.string().min(1).optional(),
  scope: z.enum(['GLOBAL', 'LEAGUE']).optional(),
  leagueId: z.string().cuid().optional().nullable(),
  pinned: z.boolean().optional(),
  activeUntil: z.string().datetime().optional().nullable(),
});

export type UpdateAnnouncementDto = z.infer<typeof updateAnnouncementSchema>;
