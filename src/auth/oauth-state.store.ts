import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '../config/config.service';

/** Lifetime of an OAuth `state` value (covers the user's time on the provider consent screen). */
const STATE_TTL = '10m';

/** Marks a token as an OAuth state value, preventing reuse of unrelated JWTs as state. */
const STATE_PURPOSE = 'oauth_state';

export interface OAuthStatePayload {
  /** When set, the OAuth callback links the provider to this existing account instead of logging in. */
  linkUserId?: string;
  /** Frontend URL to return the user to after the callback completes. */
  redirect?: string;
}

interface SignedStatePayload extends OAuthStatePayload {
  purpose: string;
}

/**
 * Issues and verifies OAuth `state` values.
 *
 * The state is a short-lived, signed JWT that fully encodes the linking intent
 * ({@link OAuthStatePayload}). Because it is self-contained, it survives backend
 * restarts and is valid across every instance behind a load balancer — unlike a
 * per-process in-memory map, which would lose `linkUserId` whenever the callback
 * landed on a different instance and silently downgrade an account-link into a
 * login (switching the user into a different account by provider email).
 */
@Injectable()
export class OAuthStateStore {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  /** Creates a signed `state` value carrying the given linking intent. */
  create(payload: OAuthStatePayload = {}): string {
    const claims: SignedStatePayload = { purpose: STATE_PURPOSE };
    if (payload.linkUserId) claims.linkUserId = payload.linkUserId;
    if (payload.redirect) claims.redirect = payload.redirect;
    return this.jwtService.sign(claims, {
      secret: this.configService.jwt.secret,
      expiresIn: STATE_TTL,
    });
  }

  /**
   * Whether a `state` value is structurally one of our signed state tokens
   * (a three-segment JWT), as opposed to the opaque random string used by plain
   * social-login flows.
   *
   * Combined with a failed {@link verify}, a `true` result means the token was a
   * link/state attempt that expired or was tampered with — the callback must then
   * refuse to fall back to login/new-user creation, rather than silently creating
   * a phantom account from the provider email.
   */
  isSignedStateShape(state: string): boolean {
    return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(state);
  }

  /**
   * Verifies and decodes a `state` value.
   *
   * Returns `undefined` for any value that is not a valid, unexpired state JWT
   * issued by {@link create} (e.g. login flows that send opaque random state, or
   * tampered/expired values), in which case the caller treats the callback as a
   * plain login rather than an account link.
   */
  verify(state: string): OAuthStatePayload | undefined {
    try {
      const decoded = this.jwtService.verify<SignedStatePayload>(state, {
        secret: this.configService.jwt.secret,
      });
      if (decoded?.purpose !== STATE_PURPOSE) {
        return undefined;
      }
      return {
        linkUserId: decoded.linkUserId,
        redirect: decoded.redirect,
      };
    } catch {
      return undefined;
    }
  }
}
