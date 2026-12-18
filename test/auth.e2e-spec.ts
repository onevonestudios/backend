import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';

async function waitFor<T>(
  getter: () => T,
  predicate: (v: T) => boolean,
  timeoutMs = 5000,
): Promise<T> {
  const start = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const value = getter();
    if (predicate(value)) return value;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor: timeout after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('Auth (e2e)', () => {
  const emailBase = `e2e+auth-${Date.now()}`;
  const password = 'Password!123';

  let appInstance: any;

  beforeAll(async () => {
    appInstance = await createTestApp();
  });

  beforeEach(async () => {
    await cleanDatabase(appInstance.prisma);
    appInstance.emailState.verificationOtps.length = 0;
    appInstance.emailState.sent.length = 0;
  });

  afterAll(async () => {
    await appInstance?.app?.close();
  });

  it('register -> verify-email -> login', async () => {
    const email = `${emailBase}@example.com`;
    const displayName = 'E2E Auth User';

    const registerRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password, displayName });

    expect(registerRes.status).toBe(201);
    expect(registerRes.body.status).toBe(true);
    expect(registerRes.body.data.user.email).toBe(email);

    const otps = await waitFor(
      () => appInstance.emailState.verificationOtps.slice(),
      (v) => v.length > 0,
    );
    const otp = otps[otps.length - 1];
    expect(String(otp)).toHaveLength(6);

    const verifyRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ email, otp });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.status).toBe(true);

    const loginRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.status).toBe(true);
    expect(loginRes.body.data.accessToken).toBeDefined();
    expect(loginRes.body.data.refreshToken).toBeDefined();
  });

  it('register-fc-mobile stores email without a phone', async () => {
    const email = `${emailBase}-mobile@example.com`;

    const registerRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/register-fc-mobile')
      .send({ email, password });

    expect(registerRes.status).toBe(201);
    expect(registerRes.body.status).toBe(true);
    expect(registerRes.body.data.user.email).toBe(email.toLowerCase());
    expect(registerRes.body.data.user.phone).toBeNull();
    expect(registerRes.body.data.user.displayName).toBeTruthy();
  });

  it('register duplicate email returns 409', async () => {
    const email = `${emailBase}-dup@example.com`;
    const displayName = 'Duplicate Email User';

    await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password, displayName })
      .expect(201);

    const dupRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password, displayName });

    expect(dupRes.status).toBe(409);
  });

  it('login fails before verify-email', async () => {
    const email = `${emailBase}-unverified@example.com`;
    const displayName = 'Unverified User';

    await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password, displayName })
      .expect(201);

    const loginRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password });

    expect(loginRes.status).toBe(401);
  });

  it('refresh token returns new access token', async () => {
    const email = `${emailBase}-refresh@example.com`;
    const displayName = 'Refresh Token User';

    await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ email, password, displayName })
      .expect(201);

    const otps = await waitFor(
      () => appInstance.emailState.verificationOtps.slice(),
      (v) => v.length > 0,
    );
    const otp = otps[otps.length - 1];

    await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/verify-email')
      .send({ email, otp })
      .expect(200);

    const loginRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(200);

    const { refreshToken } = loginRes.body.data;

    const refreshRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .send({ refreshToken })
      .expect(200);

    expect(refreshRes.body.status).toBe(true);
    expect(refreshRes.body.data.accessToken).toBeDefined();
    expect(refreshRes.body.data.refreshToken).toBeDefined();
  });
});

