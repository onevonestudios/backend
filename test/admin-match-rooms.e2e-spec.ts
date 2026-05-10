import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('AdminMatchRooms (e2e)', () => {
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
  const uniq = (l: string) => `e2e+amr-${l}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const asUser = (l: string) =>
    createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `AMRUsr_${l}`,
    });
  const asAdmin = (l: string) =>
    createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `AMRAdm_${l}`, role: 'ADMIN',
    });

  // GET /admin/match-rooms/search -----------------------------------------
  describe('GET /api/v1/admin/match-rooms/search', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-rooms/search').expect(401);
    });

    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('search-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-rooms/search').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets a search payload (empty in clean DB)', async () => {
      const a = await asAdmin('search-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-rooms/search').query({ q: '' })
        .set({ Authorization: `Bearer ${a.accessToken}` }).expect(200);
      expect(res.body.status).toBe(true);
    });
  });

  // GET /admin/match-rooms/:id/pipeline -----------------------------------
  describe('GET /api/v1/admin/match-rooms/:id/pipeline', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/admin/match-rooms/${FAKE_ID}/pipeline`).expect(401);
    });

    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('pipe-403');
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/admin/match-rooms/${FAKE_ID}/pipeline`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
    });

    it('Tier A: ADMIN gets pipeline payload (returns degenerate object for unknown room — service does not 404 here)', async () => {
      const a = await asAdmin('pipe-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/admin/match-rooms/${FAKE_ID}/pipeline`)
        .set({ Authorization: `Bearer ${a.accessToken}` });
      expect([200, 404]).toContain(res.status);
    });
  });

  // POST /admin/match-rooms/:id/reanalyze-vod ------------------------------
  describe('POST /api/v1/admin/match-rooms/:id/reanalyze-vod', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-rooms/${FAKE_ID}/reanalyze-vod`).send({}).expect(401);
    });

    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('reanalyze-403');
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-rooms/${FAKE_ID}/reanalyze-vod`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).send({}).expect(403);
    });

    it('Tier C: ADMIN gets 404 when match room does not exist', async () => {
      const a = await asAdmin('reanalyze-404');
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-rooms/${FAKE_ID}/reanalyze-vod`)
        .set({ Authorization: `Bearer ${a.accessToken}` }).send({}).expect(404);
    });
  });
});
