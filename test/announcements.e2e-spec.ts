import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Announcements (e2e)', () => {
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
    return `e2e+ann-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }
  const asUser = (label: string) =>
    createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label), password: 'Password!123', displayName: `AnnUsr_${label}`,
    });
  const asAdmin = (label: string) =>
    createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label), password: 'Password!123', displayName: `AnnAdm_${label}`, role: 'ADMIN',
    });

  // POST /announcements ----------------------------------------------------
  describe('POST /api/v1/announcements', () => {
    const validBody = { title: 'Hi', body: 'Hello world', scope: 'GLOBAL' as const };

    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/announcements').send(validBody).expect(401);
    });

    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('post-403');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/announcements').set({ Authorization: `Bearer ${u.accessToken}` })
        .send(validBody).expect(403);
    });

    it('Tier A: ADMIN creates a global announcement', async () => {
      const a = await asAdmin('post-ok');
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/announcements').set({ Authorization: `Bearer ${a.accessToken}` })
        .send(validBody).expect(201);
      expect(res.body.status).toBe(true);
      expect(res.body.data.id).toBeDefined();
      expect(res.body.data.title).toBe('Hi');
      expect(res.body.data.scope).toBe('GLOBAL');
    });
  });

  // PUT /announcements/:id -------------------------------------------------
  describe('PUT /api/v1/announcements/:id', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .put('/api/v1/announcements/some-id').send({ title: 'x' }).expect(401);
    });

    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('put-403');
      await request(appInstance.app.getHttpServer())
        .put('/api/v1/announcements/some-id').set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ title: 'x' }).expect(403);
    });

    it('Tier A + Tier C: ADMIN updates an existing one (200) and gets 404 on unknown id', async () => {
      const a = await asAdmin('put-ok');
      const created = await request(appInstance.app.getHttpServer())
        .post('/api/v1/announcements').set({ Authorization: `Bearer ${a.accessToken}` })
        .send({ title: 'Initial', body: 'b', scope: 'GLOBAL' }).expect(201);
      const id = created.body.data.id;
      const upd = await request(appInstance.app.getHttpServer())
        .put(`/api/v1/announcements/${id}`).set({ Authorization: `Bearer ${a.accessToken}` })
        .send({ title: 'Updated' }).expect(200);
      expect(upd.body.data.title).toBe('Updated');
      await request(appInstance.app.getHttpServer())
        .put('/api/v1/announcements/00000000-0000-0000-0000-000000000000')
        .set({ Authorization: `Bearer ${a.accessToken}` })
        .send({ title: 'Unknown' }).expect(404);
    });
  });

  // GET /announcements/admin -----------------------------------------------
  describe('GET /api/v1/announcements/admin', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/announcements/admin').expect(401);
    });

    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('admin-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/announcements/admin').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets the list (empty in clean DB)', async () => {
      const a = await asAdmin('admin-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/announcements/admin').set({ Authorization: `Bearer ${a.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });

  // GET /announcements/for-dashboard ---------------------------------------
  describe('GET /api/v1/announcements/for-dashboard', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/announcements/for-dashboard').expect(401);
    });

    it('Tier A: USER gets list (empty)', async () => {
      const u = await asUser('dash-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/announcements/for-dashboard').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });

  // GET /announcements/for-league/:leagueId --------------------------------
  describe('GET /api/v1/announcements/for-league/:leagueId', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/announcements/for-league/some-id').expect(401);
    });

    it('Tier A: USER gets list for a (non-existent) league (empty array, not 404)', async () => {
      const u = await asUser('byleague-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/announcements/for-league/00000000-0000-0000-0000-000000000000')
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });

  // POST /announcements/:id/dismiss ----------------------------------------
  describe('POST /api/v1/announcements/:id/dismiss', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/announcements/some-id/dismiss').expect(401);
    });

    it('Tier A: USER can dismiss an existing announcement', async () => {
      const a = await asAdmin('dismiss-admin');
      const created = await request(appInstance.app.getHttpServer())
        .post('/api/v1/announcements').set({ Authorization: `Bearer ${a.accessToken}` })
        .send({ title: 'Pls dismiss', body: 'x', scope: 'GLOBAL' }).expect(201);
      const id = created.body.data.id;
      const u = await asUser('dismiss-user');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/announcements/${id}/dismiss`)
        .set({ Authorization: `Bearer ${u.accessToken}` }).expect(201);
      expect(res.body.status).toBe(true);
    });
  });

  // DELETE /announcements/:id ----------------------------------------------
  describe('DELETE /api/v1/announcements/:id', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .delete('/api/v1/announcements/some-id').expect(401);
    });

    it('Tier B: 403 for a normal USER', async () => {
      const u = await asUser('del-403');
      await request(appInstance.app.getHttpServer())
        .delete('/api/v1/announcements/some-id').set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(403);
    });

    it('Tier A + Tier C: ADMIN deletes existing one and gets 404 for unknown id', async () => {
      const a = await asAdmin('del-ok');
      const created = await request(appInstance.app.getHttpServer())
        .post('/api/v1/announcements').set({ Authorization: `Bearer ${a.accessToken}` })
        .send({ title: 'To delete', body: 'x', scope: 'GLOBAL' }).expect(201);
      await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/announcements/${created.body.data.id}`)
        .set({ Authorization: `Bearer ${a.accessToken}` }).expect(200);
      await request(appInstance.app.getHttpServer())
        .delete('/api/v1/announcements/00000000-0000-0000-0000-000000000000')
        .set({ Authorization: `Bearer ${a.accessToken}` }).expect(404);
    });
  });
});
