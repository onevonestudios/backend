/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { UserRole } from '@prisma/client';
import { Permission } from './permission.enum';
import { PERMISSION_GROUPS } from './permission-groups';

/** All permissions as a flat array (SUPER_ADMIN set). */
const ALL_PERMISSIONS: Permission[] = [
  ...PERMISSION_GROUPS.USERS,
  ...PERMISSION_GROUPS.ADMINS,
  ...PERMISSION_GROUPS.LEAGUES,
  ...PERMISSION_GROUPS.SEASONS,
  ...PERMISSION_GROUPS.ANNOUNCEMENTS,
  ...PERMISSION_GROUPS.MATCHES_DISPUTES,
  ...PERMISSION_GROUPS.SKILL_VERIFICATION,
  ...PERMISSION_GROUPS.ANALYTICS,
  ...PERMISSION_GROUPS.FINANCIALS,
  ...PERMISSION_GROUPS.AUDIT,
  ...PERMISSION_GROUPS.PROMOTION_RELEGATION,
  ...PERMISSION_GROUPS.GAME_VERSIONS,
  ...PERMISSION_GROUPS.CHAMPIONS_LEAGUE,
  ...PERMISSION_GROUPS.SUPPORT,
];

/** ADMIN: all groups except Admins, Financials, Audit. */
const ADMIN_PERMISSIONS: Permission[] = [
  ...PERMISSION_GROUPS.USERS,
  ...PERMISSION_GROUPS.LEAGUES,
  ...PERMISSION_GROUPS.SEASONS,
  ...PERMISSION_GROUPS.ANNOUNCEMENTS,
  ...PERMISSION_GROUPS.MATCHES_DISPUTES,
  ...PERMISSION_GROUPS.SKILL_VERIFICATION,
  ...PERMISSION_GROUPS.PROMOTION_RELEGATION,
  ...PERMISSION_GROUPS.GAME_VERSIONS,
  ...PERMISSION_GROUPS.CHAMPIONS_LEAGUE,
  ...PERMISSION_GROUPS.SUPPORT,
];

/**
 * Default role–permission mapping (seed).
 * USER has no permissions; ADMIN has all except Admins/Financials/Audit; SUPER_ADMIN has all.
 */
export const RolePermissions: Record<UserRole, Permission[]> = {
  [UserRole.USER]: [],
  [UserRole.ADMIN]: ADMIN_PERMISSIONS,
  [UserRole.SUPER_ADMIN]: ALL_PERMISSIONS,
};
