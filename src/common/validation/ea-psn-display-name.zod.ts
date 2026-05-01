import { z } from 'zod';

export const EA_PSN_ID_MIN_LEN_MSG =
  'EA / PSN ID must be at least 2 characters';
export const EA_PSN_ID_MAX_LEN_MSG =
  'EA / PSN ID must be at most 50 characters';
export const EA_PSN_ID_NO_SPACES_MSG = 'EA / PSN ID cannot contain spaces';

/** User-provided profile display name: EA/PSN-style, no spaces (matches account username rules). */
const eaPsnUserDisplayNameZod = z
  .string()
  .min(2, EA_PSN_ID_MIN_LEN_MSG)
  .max(50, EA_PSN_ID_MAX_LEN_MSG)
  .refine((s) => !/\s/.test(s), { message: EA_PSN_ID_NO_SPACES_MSG });

export const zodEaPsnDisplayName = eaPsnUserDisplayNameZod;
export const zodEaPsnDisplayNameOptional = eaPsnUserDisplayNameZod.optional();
