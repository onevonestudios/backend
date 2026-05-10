import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('PromotionRelegation (e2e)', () => {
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

  function uniqueEmail(label: string) {
    return `e2e+pr-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function asUser(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `PRUsr_${label}`,
    });
  }

  async function asAdmin(label: string) {
    return createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `PRAdm_${label}`,
      role: 'ADMIN',
    });
  }

  // ---------------------------------------------------------------------------
  // POST /promotion-relegation/seasons/bulk-process
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/promotion-relegation/seasons/bulk-process', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotion-relegation/seasons/bulk-process')
        .send({ seasonIds: ['cm0fakefakefakefakefakefa'] })
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('bulk-403');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotion-relegation/seasons/bulk-process')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .send({ seasonIds: ['cm0fakefakefakefakefakefa'] })
        .expect(403);
    });

    it('Tier A: ADMIN gets 0/1 result for an unknown season id (the per-season failure is recorded but does not abort the batch)', async () => {
      const admin = await asAdmin('bulk-ok');

      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotion-relegation/seasons/bulk-process')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ seasonIds: ['cm0fakefakefakefakefakefa'] })
        .expect(201);

      expect(res.body.status).toBe(true);
      expect(res.body.data.processed).toBe(0);
      expect(res.body.data.failed).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /promotion-relegation/seasons/:seasonId/process
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/promotion-relegation/seasons/:seasonId/process', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotion-relegation/seasons/some-id/process')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('process-403');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotion-relegation/seasons/some-id/process')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier C: ADMIN gets 404 when the seasonId does not exist', async () => {
      const admin = await asAdmin('process-404');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotion-relegation/seasons/00000000-0000-0000-0000-000000000000/process')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /promotion-relegation/eligibility
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/promotion-relegation/eligibility', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotion-relegation/eligibility')
        .expect(401);
    });

    it('Tier A: returns null payload (no season found) for a brand-new user', async () => {
      const me = await asUser('elig-empty');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotion-relegation/eligibility')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      // No season exists yet → service returns null and controller returns null in data.
      expect(res.body.data).toBeNull();
      expect(res.body.message).toMatch(/No season found/i);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /promotion-relegation/history
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/promotion-relegation/history', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotion-relegation/history')
        .expect(401);
    });

    it('Tier A: returns paginated empty history for a fresh user', async () => {
      const me = await asUser('history-empty');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotion-relegation/history')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data).toMatchObject({
        items: [],
        total: 0,
        page: 1,
      });
    });
  });

  // ---------------------------------------------------------------------------
  // GET /promotion-relegation/history/all
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/promotion-relegation/history/all', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotion-relegation/history/all')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER (lacks VIEW_PROMOTION_RELEGATION)', async () => {
      const user = await asUser('all-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotion-relegation/history/all')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets the global paginated history (empty in clean DB)', async () => {
      const admin = await asAdmin('all-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotion-relegation/history/all')
        .query({ page: '1', limit: '10' })
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data).toMatchObject({
        items: [],
        total: 0,
        page: 1,
        limit: 10,
      });
    });
  });
});
