import { z } from 'zod';

export const updateSeasonSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
    status: z.enum(['DRAFT', 'ACTIVE', 'ENDED']).optional(),
  })
  .strict()
  .refine(
    (data) => {
      if (data.startDate != null && data.endDate != null) {
        return new Date(data.startDate) < new Date(data.endDate);
      }
      return true;
    },
    { message: 'End date must be after start date', path: ['endDate'] },
  );

export type UpdateSeasonDto = z.infer<typeof updateSeasonSchema>;
