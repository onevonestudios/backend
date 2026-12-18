import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('AdminWallet (e2e)', () => {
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
  const uniq = (l: string) => `e2e+aw-${l}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const asUser = (l: string) =>
    createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `AWUsr_${l}`,
    });
  const asAdmin = (l: string) =>
    createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `AWAdm_${l}`,
    });

  describe('GET /api/v1/admin/wallet/transactions', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/wallet/transactions').expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('tx-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/wallet/transactions').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(403);
    });
    it('Tier A: ADMIN gets paginated transactions (empty)', async () => {
      const a = await asAdmin('tx-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/wallet/transactions').set({ Authorization: `Bearer ${a.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
    });
  });

  describe('POST /api/v1/admin/wallet/adjust', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/admin/wallet/adjust').send({}).expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('adj-403');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/admin/wallet/adjust').set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ userId: FAKE_ID, amountCents: 100, description: 'x' })
        .expect(403);
    });
    it('Tier A: ADMIN credits a real user wallet (+$1.00) and returns the new balance', async () => {
      const target = await asUser('adj-target');
      const a = await asAdmin('adj-ok');
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/admin/wallet/adjust').set({ Authorization: `Bearer ${a.accessToken}` })
        .send({ userId: target.user.id, amountCents: 100, description: 'unit-test credit' })
        .expect(201);
      expect(res.body.status).toBe(true);
      expect(res.body.data.balanceCoins).toBe(100);
    });
  });

  describe('GET /api/v1/admin/wallet/withdrawals', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/wallet/withdrawals').expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('w-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/wallet/withdrawals').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(403);
    });
    it('Tier A: ADMIN gets paginated withdrawal requests (empty)', async () => {
      const a = await asAdmin('w-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/wallet/withdrawals').set({ Authorization: `Bearer ${a.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
    });
  });

  describe('PATCH /api/v1/admin/wallet/withdrawals/:id', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/admin/wallet/withdrawals/${FAKE_ID}`).send({ status: 'COMPLETED' })
        .expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('upd-403');
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/admin/wallet/withdrawals/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ status: 'COMPLETED' }).expect(403);
    });
    it('Tier C: ADMIN gets non-2xx for an unknown withdrawal id', async () => {
      const a = await asAdmin('upd-404');
      const res = await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/admin/wallet/withdrawals/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${a.accessToken}` })
        .send({ status: 'COMPLETED' });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('GET /api/v1/admin/wallet/donations', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/wallet/donations').expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('don-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/wallet/donations').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(403);
    });
    it('Tier A: ADMIN gets paginated donations (empty)', async () => {
      const a = await asAdmin('don-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/wallet/donations').set({ Authorization: `Bearer ${a.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
    });
  });
});
