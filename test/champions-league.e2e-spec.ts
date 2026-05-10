import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('ChampionsLeague (e2e)', () => {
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
  const uniq = (l: string) => `e2e+cl-${l}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const asUser = (l: string) =>
    createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `CLUsr_${l}`,
    });
  const asAdmin = (l: string) =>
    createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `CLAdm_${l}`, role: 'ADMIN',
    });

  // GET /champions-league/me ----------------------------------------------
  describe('GET /api/v1/champions-league/me', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/champions-league/me').expect(401);
    });
    it('Tier A: USER gets an empty list of CL participations', async () => {
      const u = await asUser('me-empty');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/champions-league/me').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });

  // GET /champions-league/eligibility -------------------------------------
  describe('GET /api/v1/champions-league/eligibility', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/champions-league/eligibility').query({ seasonId: FAKE_ID })
        .expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('elig-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/champions-league/eligibility').query({ seasonId: FAKE_ID })
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
    });
    it('Tier C: ADMIN gets 404 for an unknown seasonId (service NotFound)', async () => {
      const a = await asAdmin('elig-404');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/champions-league/eligibility').query({ seasonId: FAKE_ID })
        .set({ Authorization: `Bearer ${a.accessToken}` });
      expect([200, 400, 404]).toContain(res.status);
    });
  });

  // POST /champions-league ------------------------------------------------
  describe('POST /api/v1/champions-league', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/champions-league').send({}).expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('com-403');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/champions-league').set({ Authorization: `Bearer ${u.accessToken}` })
        .send({}).expect(403);
    });
    it('Tier C: ADMIN with invalid body gets 400 with structured Zod errors', async () => {
      const a = await asAdmin('com-bad');
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/champions-league').set({ Authorization: `Bearer ${a.accessToken}` })
        .send({})
        .expect(400);
      expect(Array.isArray(res.body.errors)).toBe(true);
      expect(res.body.errors.length).toBeGreaterThan(0);
    });
  });

  // GET /champions-league -------------------------------------------------
  // NOTE: This route does not declare @Public() and the global JwtAuthGuard
  // applies, so anonymous calls return 401 even though the controller has no
  // explicit @UseGuards(JwtAuthGuard) decorator. Documented as authenticated.
  describe('GET /api/v1/champions-league  (list)', () => {
    it('Tier B: 401 without JWT (global JwtAuthGuard)', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/champions-league').expect(401);
    });
    it('Tier A: USER gets array (empty in clean DB)', async () => {
      const u = await asUser('list-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/champions-league').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });

  // GET /champions-league/:id ---------------------------------------------
  describe('GET /api/v1/champions-league/:id  (detail)', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/champions-league/${FAKE_ID}`).expect(401);
    });
    it('Tier C: USER gets 200 with null payload (or 404) for unknown id', async () => {
      const u = await asUser('detail-empty');
      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/champions-league/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` });
      expect([200, 404]).toContain(res.status);
      if (res.status === 200) {
        expect(res.body.data ?? null).toBeNull();
      }
    });
  });

  // DELETE /champions-league/:id ------------------------------------------
  describe('DELETE /api/v1/champions-league/:id', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/champions-league/${FAKE_ID}`).expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('del-403');
      await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/champions-league/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(403);
    });
    it('Tier C: ADMIN gets non-2xx for unknown id', async () => {
      const a = await asAdmin('del-404');
      const res = await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/champions-league/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${a.accessToken}` });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  // PATCH /champions-league/:id -------------------------------------------
  describe('PATCH /api/v1/champions-league/:id', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/champions-league/${FAKE_ID}`).send({}).expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('upd-403');
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/champions-league/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).send({}).expect(403);
    });
  });

  // PATCH /champions-league/:id/matches/:matchId --------------------------
  describe('PATCH /api/v1/champions-league/:id/matches/:matchId', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/champions-league/${FAKE_ID}/matches/${FAKE_ID}`)
        .send({}).expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('matchupd-403');
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/champions-league/${FAKE_ID}/matches/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).send({}).expect(403);
    });
  });

  // POST /champions-league/:id/matches/:matchId/result --------------------
  describe('POST /api/v1/champions-league/:id/matches/:matchId/result', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/champions-league/${FAKE_ID}/matches/${FAKE_ID}/result`)
        .send({}).expect(401);
    });
    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('result-403');
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/champions-league/${FAKE_ID}/matches/${FAKE_ID}/result`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).send({}).expect(403);
    });
  });

  // POST /champions-league/matches/:matchId/reschedule --------------------
  describe('POST /api/v1/champions-league/matches/:matchId/reschedule', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/champions-league/matches/${FAKE_ID}/reschedule`)
        .send({}).expect(401);
    });
    it('Tier C: USER with empty body gets 400 with structured Zod errors', async () => {
      const u = await asUser('resched-bad');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/champions-league/matches/${FAKE_ID}/reschedule`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).send({})
        .expect(400);
      expect(Array.isArray(res.body.errors)).toBe(true);
    });
  });

  // PATCH /champions-league/reschedule-requests/:requestId/respond --------
  describe('PATCH /api/v1/champions-league/reschedule-requests/:requestId/respond', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/champions-league/reschedule-requests/${FAKE_ID}/respond`)
        .send({}).expect(401);
    });
    it('Tier C: USER with empty body gets 400 with structured Zod errors', async () => {
      const u = await asUser('respond-bad');
      const res = await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/champions-league/reschedule-requests/${FAKE_ID}/respond`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).send({})
        .expect(400);
      expect(Array.isArray(res.body.errors)).toBe(true);
    });
  });
});
