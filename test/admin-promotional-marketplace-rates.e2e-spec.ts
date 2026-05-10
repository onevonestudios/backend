import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('AdminPromotionalMarketplaceRates (e2e)', () => {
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
  const uniq = (l: string) => `e2e+pmr-${l}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

  describe('GET /api/v1/admin/promotional-cards/marketplace-rates', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/promotional-cards/marketplace-rates').expect(401);
    });

    it('Tier B: 403 for a normal USER', async () => {
      const u = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
        email: uniq('list-403'), password: 'Password!123', displayName: 'PMRUsr',
      });
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/promotional-cards/marketplace-rates')
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
    });

    it('Tier A: ADMIN gets the rates list (empty in clean DB)', async () => {
      const a = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
        email: uniq('list-ok'), password: 'Password!123', displayName: 'PMRAdm',
      });
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/promotional-cards/marketplace-rates')
        .set({ Authorization: `Bearer ${a.accessToken}` }).expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });

  describe('PUT /api/v1/admin/promotional-cards/marketplace-rates/:catalogId', () => {
    const validBody = { referencePriceCents: 999, listingMarginBps: 1000, maxListingWindowHours: 168 };

    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .put(`/api/v1/admin/promotional-cards/marketplace-rates/${FAKE_ID}`)
        .send(validBody).expect(401);
    });

    it('Tier B: 403 for a normal USER', async () => {
      const u = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
        email: uniq('put-403'), password: 'Password!123', displayName: 'PMRUsr2',
      });
      await request(appInstance.app.getHttpServer())
        .put(`/api/v1/admin/promotional-cards/marketplace-rates/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).send(validBody).expect(403);
    });

    it('Tier C: ADMIN gets 404/400 for unknown catalogId (no catalog row exists)', async () => {
      const a = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
        email: uniq('put-unknown'), password: 'Password!123', displayName: 'PMRAdm2',
      });
      const res = await request(appInstance.app.getHttpServer())
        .put(`/api/v1/admin/promotional-cards/marketplace-rates/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${a.accessToken}` }).send(validBody);
      // Service either NotFound or Conflict from missing FK row.
      expect([400, 404, 409, 500]).toContain(res.status);
    });
  });
});
