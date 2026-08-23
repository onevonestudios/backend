import type { Response } from 'express';
import type { ConfigService } from '../config/config.service';
import {
  REFRESH_TOKEN_COOKIE_NAME,
  parseDurationToMilliseconds,
  setRefreshTokenCookie,
  clearRefreshTokenCookie,
} from './auth-cookies.util';

function makeConfig(nodeEnv: string, refreshExpiration = '7d'): ConfigService {
  return {
    app: { nodeEnv },
    jwt: { refreshExpiration },
  } as unknown as ConfigService;
}

function makeRes(): Response & {
  cookie: jest.Mock;
  clearCookie: jest.Mock;
} {
  return {
    cookie: jest.fn(),
    clearCookie: jest.fn(),
  } as unknown as Response & { cookie: jest.Mock; clearCookie: jest.Mock };
}

describe('auth-cookies.util', () => {
  describe('parseDurationToMilliseconds', () => {
    it('parses unit suffixes', () => {
      expect(parseDurationToMilliseconds('30s')).toBe(30_000);
      expect(parseDurationToMilliseconds('15m')).toBe(15 * 60_000);
      expect(parseDurationToMilliseconds('24h')).toBe(24 * 3_600_000);
      expect(parseDurationToMilliseconds('7d')).toBe(7 * 86_400_000);
    });

    it('treats a bare number as seconds', () => {
      expect(parseDurationToMilliseconds('3600')).toBe(3_600_000);
    });

    it('falls back to 7 days for unrecognized input', () => {
      expect(parseDurationToMilliseconds('not-a-duration')).toBe(7 * 86_400_000);
    });
  });

  describe('setRefreshTokenCookie', () => {
    it('uses sameSite=lax so the cookie survives off-site top-level navigation (email deep links)', () => {
      const res = makeRes();
      setRefreshTokenCookie(res, 'the-refresh-token', makeConfig('development'));

      expect(res.cookie).toHaveBeenCalledTimes(1);
      const [name, value, options] = res.cookie.mock.calls[0];
      expect(name).toBe(REFRESH_TOKEN_COOKIE_NAME);
      expect(value).toBe('the-refresh-token');
      expect(options).toMatchObject({
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 7 * 86_400_000,
      });
    });

    it('is not secure outside production but secure in production', () => {
      const devRes = makeRes();
      setRefreshTokenCookie(devRes, 't', makeConfig('development'));
      expect(devRes.cookie.mock.calls[0][2].secure).toBe(false);

      const prodRes = makeRes();
      setRefreshTokenCookie(prodRes, 't', makeConfig('production'));
      expect(prodRes.cookie.mock.calls[0][2].secure).toBe(true);
    });
  });

  describe('clearRefreshTokenCookie', () => {
    it('clears with matching attributes (httpOnly, sameSite=lax, path) so the browser actually removes it', () => {
      const res = makeRes();
      clearRefreshTokenCookie(res, makeConfig('production'));

      expect(res.clearCookie).toHaveBeenCalledTimes(1);
      const [name, options] = res.clearCookie.mock.calls[0];
      expect(name).toBe(REFRESH_TOKEN_COOKIE_NAME);
      expect(options).toMatchObject({
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: true,
      });
    });
  });
});
