import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';

export interface OAuthExchangePayload {
  accessToken: string;
  refreshToken: string;
  twitchLogin?: string;
}

const TTL_MS = 120_000; // 2 minutes

interface StoredEntry {
  payload: OAuthExchangePayload;
  expiresAt: number;
}

/**
 * Single-use codes exchanged via POST /auth/oauth/exchange after OAuth redirects
 * (no session JWTs in the browser URL).
 */
@Injectable()
export class OAuthTokenExchangeStore {
  private readonly store = new Map<string, StoredEntry>();

  create(payload: OAuthExchangePayload): string {
    this.cleanupExpired();
    const code = randomBytes(32).toString('hex');
    this.store.set(code, {
      payload: { ...payload },
      expiresAt: Date.now() + TTL_MS,
    });
    return code;
  }

  /** Consume and invalidate the code; returns undefined if missing or expired. */
  consume(code: string): OAuthExchangePayload | undefined {
    const trimmed = code?.trim();
    if (!trimmed) return undefined;
    const entry = this.store.get(trimmed);
    this.store.delete(trimmed);
    if (!entry || entry.expiresAt < Date.now()) {
      return undefined;
    }
    return entry.payload;
  }

  private cleanupExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.store.entries()) {
      if (entry.expiresAt < now) {
        this.store.delete(key);
      }
    }
  }
}
