import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('GameVersion (e2e)', () => {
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
    return `e2e+gv-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function asAdmin(label: string) {
    return createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `GVAdm_${label}`,
      role: 'ADMIN',
    });
  }

  async function asUser(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `GVUsr_${label}`,
    });
  }

  async function seedVersion(code: string, opts?: { name?: string; isActive?: boolean; order?: number }) {
    return appInstance.prisma.gameVersion.upsert({
      where: { code },
      create: {
        code,
        name: opts?.name ?? code,
        isActive: opts?.isActive ?? true,
        order: opts?.order ?? 1,
      },
      update: {
        name: opts?.name ?? code,
        isActive: opts?.isActive ?? true,
        order: opts?.order ?? 1,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // GET /game-versions
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/game-versions', () => {
    it('Tier B: returns 401 without JWT (JwtAuthGuard is global, route is not @Public)', async () => {
      await request(appInstance.app.getHttpServer()).get('/api/v1/game-versions').expect(401);
    });

    it('Tier A: returns all game versions for an authenticated USER, ordered by order asc', async () => {
      await seedVersion('FC25', { order: 1 });
      await seedVersion('FC24', { order: 0, isActive: false });
      const user = await asUser('list');

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/game-versions')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      const codes = res.body.data.map((v: any) => v.code);
      expect(codes).toEqual(['FC24', 'FC25']);
    });

    it('Tier A: ?activeOnly=true filters out inactive versions', async () => {
      await seedVersion('FC25', { order: 1, isActive: true });
      await seedVersion('FC24', { order: 0, isActive: false });
      const user = await asUser('active-filter');

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/game-versions')
        .query({ activeOnly: 'true' })
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(200);

      const codes = res.body.data.map((v: any) => v.code);
      expect(codes).toEqual(['FC25']);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /game-versions/active
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/game-versions/active', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/game-versions/active')
        .expect(401);
    });

    it('Tier A: returns only active versions', async () => {
      await seedVersion('FC25', { isActive: true });
      await seedVersion('FC24', { isActive: false });
      const user = await asUser('active');

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/game-versions/active')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(200);

      expect(res.body.data.every((v: any) => v.isActive === true)).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /game-versions/:id
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/game-versions/:id', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/game-versions/some-id')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER (lacks VIEW_GAME_VERSIONS)', async () => {
      const user = await asUser('byid-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/game-versions/some-id')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets a single game version by id', async () => {
      const v = await seedVersion('FC25');
      const admin = await asAdmin('byid-ok');

      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/game-versions/${v.id}`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);

      expect(res.body.data.code).toBe('FC25');
    });

    it('Tier C: ADMIN gets 404 for an unknown id', async () => {
      const admin = await asAdmin('byid-404');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/game-versions/00000000-0000-0000-0000-000000000000')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /game-versions
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/game-versions', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/game-versions')
        .send({ code: 'FC30', name: 'FC 30' })
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('post-403');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/game-versions')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .send({ code: 'FC30', name: 'FC 30' })
        .expect(403);
    });

    it('Tier A: ADMIN creates a new version (uppercased code, default order)', async () => {
      const admin = await asAdmin('post-ok');

      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/game-versions')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ code: 'fc30', name: 'FC 30' })
        .expect(201);

      expect(res.body.data.code).toBe('FC30');
      expect(res.body.data.name).toBe('FC 30');
      expect(res.body.data.isActive).toBe(true);
    });

    it('Tier C: returns 409 when the code already exists', async () => {
      await seedVersion('FC25');
      const admin = await asAdmin('post-conflict');

      await request(appInstance.app.getHttpServer())
        .post('/api/v1/game-versions')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ code: 'FC25', name: 'FC 25 Dup' })
        .expect(409);
    });
  });

  // ---------------------------------------------------------------------------
  // PATCH /game-versions/:id
  // ---------------------------------------------------------------------------

  describe('PATCH /api/v1/game-versions/:id', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch('/api/v1/game-versions/some-id')
        .send({ name: 'Updated' })
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('patch-403');
      await request(appInstance.app.getHttpServer())
        .patch('/api/v1/game-versions/some-id')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .send({ name: 'Updated' })
        .expect(403);
    });

    it('Tier A: ADMIN renames a version', async () => {
      const v = await seedVersion('FC25', { name: 'FC 25' });
      const admin = await asAdmin('patch-ok');

      const res = await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/game-versions/${v.id}`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ name: 'EA FC 25 (Renamed)' })
        .expect(200);

      expect(res.body.data.name).toBe('EA FC 25 (Renamed)');
    });

    it('Tier C: ADMIN cannot deactivate the last active version (400)', async () => {
      // Seed exactly one active version.
      const v = await seedVersion('FC25', { isActive: true });
      const admin = await asAdmin('patch-last-active');

      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/game-versions/${v.id}`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ isActive: false })
        .expect(400);
    });
  });
});
