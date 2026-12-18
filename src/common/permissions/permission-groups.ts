import { Permission } from './permission.enum';

/**
 * Default permission definitions grouped by domain.
 * Used to build role-permission mapping (seed).
 */
export const PERMISSION_GROUPS = {
  USERS: [
    Permission.VIEW_USERS,
    Permission.EDIT_USERS,
    Permission.DISABLE_USERS,
    Permission.SET_USER_SKILL_TIER,
  ] as const,

  ADMINS: [
    Permission.VIEW_ADMINS,
    Permission.INVITE_ADMIN,
    Permission.EDIT_ADMIN,
    Permission.DELETE_ADMIN,
  ] as const,

  LEAGUES: [
    Permission.VIEW_LEAGUES,
    Permission.CREATE_LEAGUE,
    Permission.EDIT_LEAGUE,
    Permission.UPDATE_LEAGUE_STATUS,
    Permission.BULK_UPDATE_LEAGUES,
    Permission.APPROVE_REGISTRATION,
    Permission.CONFIRM_REGISTRATION_PAYMENT,
    Permission.GENERATE_FIXTURES,
  ] as const,

  SEASONS: [
    Permission.VIEW_SEASONS,
    Permission.CREATE_SEASON,
    Permission.EDIT_SEASON,
    Permission.DELETE_SEASON,
    Permission.EDIT_SEASON_TIER,
  ] as const,

  ANNOUNCEMENTS: [
    Permission.VIEW_ANNOUNCEMENTS,
    Permission.CREATE_ANNOUNCEMENT,
    Permission.EDIT_ANNOUNCEMENT,
    Permission.DELETE_ANNOUNCEMENT,
  ] as const,

  MATCHES_DISPUTES: [
    Permission.VIEW_LIVE_MATCHES,
    Permission.RESOLVE_DISPUTES,
    Permission.VIEW_MATCH_REVIEWS,
    Permission.MANAGE_MATCH_REVIEWS,
  ] as const,

  SKILL_VERIFICATION: [
    Permission.VIEW_SKILL_VERIFICATION,
    Permission.REVIEW_SKILL_VERIFICATION,
  ] as const,

  ANALYTICS: [Permission.VIEW_ANALYTICS] as const,

  FINANCIALS: [Permission.VIEW_FINANCIALS] as const,

  AUDIT: [Permission.VIEW_AUDIT_LOG] as const,

  PROMOTION_RELEGATION: [
    Permission.VIEW_PROMOTION_RELEGATION,
    Permission.MANAGE_PROMOTION_RELEGATION,
  ] as const,

  GAME_VERSIONS: [
    Permission.VIEW_GAME_VERSIONS,
    Permission.MANAGE_GAME_VERSIONS,
  ] as const,

  PROMOTIONAL_CARDS: [
    Permission.VIEW_PROMOTIONAL_CARDS,
    Permission.MANAGE_PROMOTIONAL_CARDS,
  ] as const,

  DIVISIONS: [Permission.VIEW_DIVISIONS, Permission.MANAGE_DIVISIONS] as const,

  CHAMPIONS_LEAGUE: [Permission.MANAGE_CHAMPIONS_LEAGUE] as const,

  TRIVIA: [Permission.VIEW_TRIVIA, Permission.MANAGE_TRIVIA] as const,

  FC_MOBILE: [Permission.VIEW_FC_MOBILE, Permission.MANAGE_FC_MOBILE] as const,

  SUPPORT: [Permission.VIEW_SUPPORT] as const,

  PILOT: [Permission.VIEW_PILOT_APPLICATIONS] as const,
} as const;

export type PermissionGroupKey = keyof typeof PERMISSION_GROUPS;
