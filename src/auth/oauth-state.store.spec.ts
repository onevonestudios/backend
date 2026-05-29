import { JwtService } from '@nestjs/jwt';
import { OAuthStateStore } from './oauth-state.store';

describe('OAuthStateStore', () => {
  const secret = 'test-oauth-state-secret';
  const linkUserId = 'user-123';
  const redirect = 'https://app.example.com/profile';

  const build = (configSecret = secret) => {
    const jwtService = new JwtService({});
    const configService: any = { jwt: { secret: configSecret } };
    const store = new OAuthStateStore(jwtService, configService);
    return { store, jwtService };
  };

  it('round-trips the linking intent through create/verify', () => {
    const { store } = build();

    const state = store.create({ linkUserId, redirect });
    const payload = store.verify(state);

    expect(payload).toEqual({ linkUserId, redirect });
  });

  it('survives across separate store instances sharing the same secret (multi-instance / restart)', () => {
    const issuer = build().store;
    const verifier = build().store;

    const state = issuer.create({ linkUserId, redirect });

    expect(verifier.verify(state)).toEqual({ linkUserId, redirect });
  });

  it('omits absent claims so login intent is represented as no linkUserId', () => {
    const { store } = build();

    const payload = store.verify(store.create());

    expect(payload).toEqual({ linkUserId: undefined, redirect: undefined });
  });

  it('treats opaque (non-JWT) login state as a plain login, not an account link', () => {
    const { store } = build();

    expect(store.verify('deadbeefcafe1234')).toBeUndefined();
  });

  it('rejects state signed with a different secret (tampered / forged)', () => {
    const issuer = build('attacker-secret').store;
    const verifier = build(secret).store;

    const forged = issuer.create({ linkUserId, redirect });

    expect(verifier.verify(forged)).toBeUndefined();
  });

  it('rejects a valid JWT that is not an OAuth state token (wrong purpose)', () => {
    const { store, jwtService } = build();

    const notAStateToken = jwtService.sign(
      { sub: linkUserId, email: 'a@b.com' },
      { secret },
    );

    expect(store.verify(notAStateToken)).toBeUndefined();
  });

  it('rejects an expired state token', () => {
    const { store, jwtService } = build();

    const expired = jwtService.sign(
      { purpose: 'oauth_state', linkUserId },
      { secret, expiresIn: '-1s' },
    );

    expect(store.verify(expired)).toBeUndefined();
  });

  describe('isSignedStateShape', () => {
    it('recognizes our signed state tokens (so expired link attempts can be detected)', () => {
      const { store } = build();

      expect(store.isSignedStateShape(store.create({ linkUserId }))).toBe(true);
    });

    it('still recognizes the shape of an expired signed state', () => {
      const { store, jwtService } = build();

      const expired = jwtService.sign(
        { purpose: 'oauth_state', linkUserId },
        { secret, expiresIn: '-1s' },
      );

      expect(store.verify(expired)).toBeUndefined();
      expect(store.isSignedStateShape(expired)).toBe(true);
    });

    it('does not treat opaque random login state as a signed token', () => {
      const { store } = build();

      expect(store.isSignedStateShape('deadbeefcafe1234567890')).toBe(false);
    });
  });
});
