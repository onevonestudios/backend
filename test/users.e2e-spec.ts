import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Users (e2e)', () => {
  let appInstance: any;

  beforeAll(async () => {
    appInstance = await createTestApp();
  });

  beforeEach(async () => {
    await cleanDatabase(appInstance.prisma);
  });

  afterAll(async () => {
    await appInstance?.app?.close();
  });

  it('GET /users/me requires JWT', async () => {
    await request(appInstance.app.getHttpServer()).get('/api/v1/users/me').expect(401);
  });

  it('GET /users/me and PUT /users/me/profile', async () => {
    const email = `e2e+users-${Date.now()}@example.com`;
    const password = 'Password!123';

    const login = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email,
      password,
      displayName: 'Original Name',
    });

    const authHeader = { Authorization: `Bearer ${login.accessToken}` };

    const meRes = await request(appInstance.app.getHttpServer())
      .get('/api/v1/users/me')
      .set(authHeader)
      .expect(200);

    expect(meRes.body.status).toBe(true);
    expect(meRes.body.data.profile.displayName).toBe('Original Name');

    const updateRes = await request(appInstance.app.getHttpServer())
      .put('/api/v1/users/me/profile')
      .set(authHeader)
      .send({ displayName: 'Updated Name' })
      .expect(200);

    expect(updateRes.body.status).toBe(true);
    expect(updateRes.body.message).toMatch(/Profile updated/i);
  });
});

