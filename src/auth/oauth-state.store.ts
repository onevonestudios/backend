import { Injectable } from '@nestjs/common';

const TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface OAuthStatePayload {
  /** When set, OAuth links this provider to the existing account */
  linkUserId?: string;
  redirect?: string;
}

interface StoredEntry {
  payload: OAuthStatePayload;
  expiresAt: number;
}

@Injectable()
export class OAuthStateStore {
  private readonly store = new Map<string, StoredEntry>();

  set(state: string, payload: OAuthStatePayload): void {
    this.cleanupExpired();
    this.store.set(state, {
      payload: { ...payload },
      expiresAt: Date.now() + TTL_MS,
    });
  }

  getAndDelete(state: string): OAuthStatePayload | undefined {
    const entry = this.store.get(state);
    this.store.delete(state);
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
