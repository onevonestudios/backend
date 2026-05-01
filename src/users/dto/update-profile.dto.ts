import { z } from 'zod';
import { createZodDto } from 'nestjs-zod';
import { zodEaPsnDisplayNameOptional } from '../../common/validation/ea-psn-display-name.zod';

const isValidTimezone = (value: string) => {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: value });
    return true;
  } catch {
    return false;
  }
};

export const updateProfileSchema = z
  .object({
    firstName: z.string().min(1).max(50).optional(),
    lastName: z.string().min(1).max(50).optional(),
    phone: z.string().optional(),
    dob: z.string().datetime().optional(),
    gender: z.enum(['MALE', 'FEMALE', 'OTHER', 'PREFER_NOT_TO_SAY']).optional(),
    bio: z.string().max(500).optional(),
    displayName: zodEaPsnDisplayNameOptional,
    /** Only allowlisted URLs (our CDN or platform presets). Use `null` to clear. */
    avatarUrl: z.union([z.string().url(), z.null()]).optional(),
    /** Sets avatar to a known preset; takes precedence over `avatarUrl` when both are sent. */
    platformAvatarId: z.string().min(1).max(64).optional(),
    preferredGameVersion: z.string().nullable().optional(),
    timezone: z
      .string()
      .min(1)
      .refine(isValidTimezone, 'Invalid timezone')
      .optional(),
  })
  .strict();

export class UpdateProfileDto extends createZodDto(updateProfileSchema) {}
