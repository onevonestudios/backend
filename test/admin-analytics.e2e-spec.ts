import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('AdminAnalytics (Payments) (e2e)', () => {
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

  const uniq = (l: string) => `e2e+aa-${l}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const asUser = (l: string) =>
    createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `AAUsr_${l}`,
    });
  const asAdmin = (l: string) =>
    createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `AAAdm_${l}`,
    });

  describe('GET /api/v1/admin/analytics/overview', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/analytics/overview').expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('overview-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/analytics/overview').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(403);
    });
    it('Tier A: ADMIN gets the overview (zeros in clean DB)', async () => {
      const a = await asAdmin('overview-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/analytics/overview').set({ Authorization: `Bearer ${a.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data.totalRevenueCents).toBe(0);
      expect(res.body.data.netRevenueCents).toBe(0);
    });
  });

  describe('GET /api/v1/admin/analytics/payments', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/analytics/payments').expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('pay-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/analytics/payments').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(403);
    });
    it('Tier A: ADMIN gets paginated payments (empty)', async () => {
      const a = await asAdmin('pay-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/analytics/payments').set({ Authorization: `Bearer ${a.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data.items).toEqual([]);
      expect(res.body.data.total).toBe(0);
    });
  });

  describe('GET /api/v1/admin/analytics/breakdown', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/analytics/breakdown').expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('break-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/analytics/breakdown').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(403);
    });
    it('Tier A: ADMIN gets breakdown buckets (empty objects)', async () => {
      const a = await asAdmin('break-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/analytics/breakdown').set({ Authorization: `Bearer ${a.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data.byTier).toEqual({});
      expect(res.body.data.bySource).toEqual({});
    });
  });
});
