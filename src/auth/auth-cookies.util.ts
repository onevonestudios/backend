import type { Response } from 'express';
import type { ConfigService } from '../config/config.service';

/** HttpOnly cookie name for refresh JWT (browser JS cannot read it). */
export const REFRESH_TOKEN_COOKIE_NAME = 'refresh_token';

/**
 * Parse JWT_EXPIRATION-style strings (e.g. 7d, 24h, 3600) to milliseconds for Set-Cookie maxAge.
 */
export function parseDurationToMilliseconds(exp: string): number {
  const s = exp.trim();
  if (/^\d+$/.test(s)) {
    return parseInt(s, 10) * 1000;
  }
  const m = /^(\d+)([smhd])$/i.exec(s);
  if (!m) {
    return 7 * 24 * 60 * 60 * 1000;
  }
  const n = parseInt(m[1], 10);
  const unit = m[2].toLowerCase();
  const mult = unit === 's' ? 1000 : unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 86400000;
  return n * mult;
}

// `lax` (not `strict`) so the cookie is attached on top-level GET navigations that
// originate off-site — e.g. clicking a deep link in a reschedule/support email. With
// `strict` the browser withholds the cookie on that first navigation, so the Next.js
// middleware sees no session and bounces a logged-in user to /signin. `lax` still
// withholds the cookie on cross-site subrequests and POSTs (the refresh endpoint is a
// same-origin POST), so CSRF protection on token refresh is preserved.
const REFRESH_COOKIE_SAME_SITE = 'lax' as const;

export function setRefreshTokenCookie(res: Response, refreshToken: string, config: ConfigService): void {
  const maxAge = parseDurationToMilliseconds(config.jwt.refreshExpiration);
  res.cookie(REFRESH_TOKEN_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    secure: config.app.nodeEnv === 'production',
    sameSite: REFRESH_COOKIE_SAME_SITE,
    path: '/',
    maxAge,
  });
}

export function clearRefreshTokenCookie(res: Response, config: ConfigService): void {
  res.clearCookie(REFRESH_TOKEN_COOKIE_NAME, {
    httpOnly: true,
    secure: config.app.nodeEnv === 'production',
    sameSite: REFRESH_COOKIE_SAME_SITE,
    path: '/',
  });
}
