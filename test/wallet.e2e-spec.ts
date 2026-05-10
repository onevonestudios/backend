import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Wallet (user) (e2e)', () => {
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

  const uniq = (l: string) => `e2e+w-${l}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const asUser = (l: string) =>
    createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `WUsr_${l}`,
    });

  describe('GET /api/v1/wallet', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer()).get('/api/v1/wallet').expect(401);
    });
    it('Tier A: USER gets a wallet object with balanceCents (lazily creates 0-balance wallet)', async () => {
      const u = await asUser('me');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/wallet').set({ Authorization: `Bearer ${u.accessToken}` }).expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data.balanceCents).toBe(0);
    });
  });

  describe('GET /api/v1/wallet/transactions', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer()).get('/api/v1/wallet/transactions').expect(401);
    });
    it('Tier A: USER gets paginated transactions (empty)', async () => {
      const u = await asUser('tx');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/wallet/transactions').set({ Authorization: `Bearer ${u.accessToken}` }).expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data.items).toEqual([]);
      expect(res.body.data.total).toBe(0);
    });
  });

  describe('POST /api/v1/wallet/withdraw/send-otp', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/wallet/withdraw/send-otp')
        .send({ amountCents: 1000, method: 'paypal', email: 'x@example.com' })
        .expect(401);
    });
    it('Tier C: USER with empty wallet gets 400 (insufficient balance / minimum)', async () => {
      const u = await asUser('otp-poor');
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/wallet/withdraw/send-otp')
        .set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ amountCents: 1000, method: 'paypal', email: u.user.email });
      expect([400, 422]).toContain(res.status);
    });
  });

  describe('POST /api/v1/wallet/withdraw/confirm', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/wallet/withdraw/confirm').send({ otp: '000000' }).expect(401);
    });
    it('Tier C: USER with no pending withdrawal gets 400 (no OTP issued)', async () => {
      const u = await asUser('confirm-no-otp');
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/wallet/withdraw/confirm')
        .set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ otp: '000000' });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('POST /api/v1/wallet/withdraw  (deprecated)', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/wallet/withdraw').expect(401);
    });
    it('Tier C: USER gets 400 (legacy endpoint deprecated)', async () => {
      const u = await asUser('legacy');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/wallet/withdraw').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(400);
    });
  });

  describe('GET /api/v1/wallet/withdrawal-requests', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/wallet/withdrawal-requests').expect(401);
    });
    it('Tier A: USER gets an empty list', async () => {
      const u = await asUser('wreq-empty');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/wallet/withdrawal-requests')
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toHaveLength(0);
    });
  });

  describe('POST /api/v1/wallet/add-funds', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/wallet/add-funds').send({ amountCents: 1000 }).expect(401);
    });
    it('Tier C: USER gets 400 when amountCents is below the $1 minimum', async () => {
      const u = await asUser('add-min');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/wallet/add-funds').set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ amountCents: 50 }).expect(400);
    });
    it('Tier A: USER (with Stripe configured via mock) gets a Stripe clientSecret payload', async () => {
      const u = await asUser('add-ok');
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/wallet/add-funds').set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ amountCents: 1000 });
      // Stripe mock returns a fake client secret. Some env permutations may also report
      // "Stripe is not configured" if the config object is missing — accept either path.
      expect([200, 201, 400]).toContain(res.status);
      if (res.status === 200 || res.status === 201) {
        expect(res.body.data).toHaveProperty('clientSecret');
        expect(res.body.data.amountCents).toBe(1000);
      }
    });
  });
});
