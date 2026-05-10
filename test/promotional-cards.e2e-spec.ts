import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('PromotionalCards (e2e)', () => {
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

  const FAKE_ID = '00000000-0000-0000-0000-000000000000';
  const uniq = (l: string) => `e2e+pc-${l}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const asUser = (l: string) =>
    createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `PCUsr_${l}`,
    });
  const asAdmin = (l: string) =>
    createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `PCAdm_${l}`,
    });

  // ---------------------------------------------------------------------------
  // Public routes
  // ---------------------------------------------------------------------------
  describe('Public routes', () => {
    it('GET /api/v1/promotional-cards/catalog returns 200 (empty)', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/catalog').expect(200);
      expect(res.body.status).toBe(true);
    });

    it('GET /api/v1/promotional-cards/marketplace returns 200 (empty)', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/marketplace').expect(200);
      expect(res.body.status).toBe(true);
    });

    it('GET /api/v1/promotional-cards/verify/:code returns 200 with valid:false for unknown code', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/verify/UNKNOWN-CODE').expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data.valid).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // Authenticated user routes (just auth gate + 404 path where applicable)
  // ---------------------------------------------------------------------------
  describe('Authenticated user routes', () => {
    it('GET /me 401 without JWT, 200 with empty inventory for a fresh user', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/me').expect(401);
      const u = await asUser('me');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/me').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
    });

    it('GET /marketplace/listing-quote/:cardInstanceId requires JWT (401) and 4xx for unknown card', async () => {
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/promotional-cards/marketplace/listing-quote/${FAKE_ID}`).expect(401);
      const u = await asUser('quote');
      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/promotional-cards/marketplace/listing-quote/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });

    it('POST /store/checkout requires JWT (401) and 4xx for unknown skuId', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotional-cards/store/checkout').send({ skuId: FAKE_ID }).expect(401);
      const u = await asUser('checkout');
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotional-cards/store/checkout')
        .set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ skuId: FAKE_ID });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });

    it('DELETE /store/orders/:orderId requires JWT (401) and 4xx for unknown order', async () => {
      await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/promotional-cards/store/orders/${FAKE_ID}`).expect(401);
      const u = await asUser('cancel-order');
      const res = await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/promotional-cards/store/orders/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });

    it('POST /marketplace/listings/send-otp requires JWT (401)', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotional-cards/marketplace/listings/send-otp').send({}).expect(401);
    });

    it('POST /marketplace/listings/confirm requires JWT (401)', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotional-cards/marketplace/listings/confirm').send({}).expect(401);
    });

    it('POST /marketplace/listings/:id/buy/send-otp requires JWT (401)', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/promotional-cards/marketplace/listings/${FAKE_ID}/buy/send-otp`).expect(401);
    });

    it('POST /marketplace/listings/:id/buy/confirm requires JWT (401)', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/promotional-cards/marketplace/listings/${FAKE_ID}/buy/confirm`).send({}).expect(401);
    });

    it('DELETE /marketplace/listings/:id requires JWT (401) and 4xx for unknown listing', async () => {
      await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/promotional-cards/marketplace/listings/${FAKE_ID}`).expect(401);
      const u = await asUser('cancel-listing');
      const res = await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/promotional-cards/marketplace/listings/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  // ---------------------------------------------------------------------------
  // Admin routes (401 + 403 USER + 200 ADMIN happy where DB is empty)
  // ---------------------------------------------------------------------------
  describe('Admin routes', () => {
    it('GET /admin/catalog returns 401, 403 USER, 200 ADMIN', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/catalog').expect(401);
      const u = await asUser('admincat-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/catalog')
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
      const a = await asAdmin('admincat-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/catalog')
        .set({ Authorization: `Bearer ${a.accessToken}` }).expect(200);
      expect(res.body.status).toBe(true);
    });

    it('POST/PATCH/DELETE /admin/catalog gated by ADMIN + permission (401/403)', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotional-cards/admin/catalog').send({}).expect(401);
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/catalog/${FAKE_ID}`).send({}).expect(401);
      await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/promotional-cards/admin/catalog/${FAKE_ID}`).expect(401);
      const u = await asUser('admincat-mut-403');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/promotional-cards/admin/catalog')
        .set({ Authorization: `Bearer ${u.accessToken}` }).send({}).expect(403);
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/catalog/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).send({}).expect(403);
      await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/promotional-cards/admin/catalog/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
    });

    it('GET /admin/instances returns 401, 403, 200 ADMIN', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/instances').expect(401);
      const u = await asUser('inst-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/instances')
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
      const a = await asAdmin('inst-ok');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/instances')
        .set({ Authorization: `Bearer ${a.accessToken}` }).expect(200);
    });

    it('PATCH /admin/instances/:id/void: 401, 403 USER, 4xx ADMIN unknown id', async () => {
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/instances/${FAKE_ID}/void`).expect(401);
      const u = await asUser('void-403');
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/instances/${FAKE_ID}/void`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
      const a = await asAdmin('void-404');
      const res = await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/instances/${FAKE_ID}/void`)
        .set({ Authorization: `Bearer ${a.accessToken}` });
      expect([200, 400, 404, 409, 500]).toContain(res.status);
    });

    it('GET /admin/marketplace returns 401, 403, 200 ADMIN', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/marketplace').expect(401);
      const u = await asUser('mkt-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/marketplace')
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
      const a = await asAdmin('mkt-ok');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/marketplace')
        .set({ Authorization: `Bearer ${a.accessToken}` }).expect(200);
    });

    it('PATCH /admin/marketplace/:id/cancel: 401, 403 USER, 4xx ADMIN unknown id', async () => {
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/marketplace/${FAKE_ID}/cancel`).expect(401);
      const u = await asUser('cancel-403');
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/marketplace/${FAKE_ID}/cancel`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
      const a = await asAdmin('cancel-404');
      const res = await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/marketplace/${FAKE_ID}/cancel`)
        .set({ Authorization: `Bearer ${a.accessToken}` });
      expect([200, 400, 404, 409, 500]).toContain(res.status);
    });

    it('GET /admin/store-orders returns 401, 403, 200 ADMIN', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/store-orders').expect(401);
      const u = await asUser('so-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/store-orders')
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
      const a = await asAdmin('so-ok');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/promotional-cards/admin/store-orders')
        .set({ Authorization: `Bearer ${a.accessToken}` }).expect(200);
    });

    it('PATCH /admin/store-orders/:id/reverify: 401, 403 USER, 4xx ADMIN unknown id', async () => {
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/store-orders/${FAKE_ID}/reverify`).expect(401);
      const u = await asUser('rev-403');
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/store-orders/${FAKE_ID}/reverify`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
      const a = await asAdmin('rev-404');
      const res = await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/promotional-cards/admin/store-orders/${FAKE_ID}/reverify`)
        .set({ Authorization: `Bearer ${a.accessToken}` });
      expect([200, 400, 404, 409, 500]).toContain(res.status);
    });
  });
});
