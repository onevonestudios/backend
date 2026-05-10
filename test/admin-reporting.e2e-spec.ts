import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('AdminReporting (e2e)', () => {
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

  const route = '/api/v1/admin/reporting/overview';

  it('Tier B: 401 without JWT', async () => {
    await request(appInstance.app.getHttpServer()).get(route).expect(401);
  });

  it('Tier B: 403 for a normal USER', async () => {
    const u = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `ar+u-${Date.now()}@example.com`, password: 'Password!123', displayName: 'ARUsr',
    });
    await request(appInstance.app.getHttpServer())
      .get(route).set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
  });

  it('Tier A: ADMIN gets reporting overview with zero counts in clean DB', async () => {
    const a = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `ar+a-${Date.now()}@example.com`, password: 'Password!123', displayName: 'ARAdm',
    });
    const res = await request(appInstance.app.getHttpServer())
      .get(route).set({ Authorization: `Bearer ${a.accessToken}` }).expect(200);
    expect(res.body.status).toBe(true);
    expect(res.body.data.totalUsers).toBeGreaterThanOrEqual(1); // we just created the admin
    expect(res.body.data.totalLeagues).toBe(0);
    expect(res.body.data.totalRevenueCents).toBe(0);
  });
});
