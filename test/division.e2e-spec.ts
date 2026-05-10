import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Division (e2e)', () => {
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
    return `e2e+div-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function asAdmin(label: string) {
    return createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `DivAdm_${label}`,
      role: 'ADMIN',
    });
  }

  async function asUser(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `DivUsr_${label}`,
    });
  }

  async function seedDivision(name: string, opts?: { order?: number; isActive?: boolean; description?: string }) {
    return appInstance.prisma.division.upsert({
      where: { name },
      create: {
        name,
        order: opts?.order ?? 0,
        isActive: opts?.isActive ?? true,
        description: opts?.description ?? null,
      },
      update: {
        order: opts?.order ?? 0,
        isActive: opts?.isActive ?? true,
        description: opts?.description ?? null,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // GET /divisions
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/divisions', () => {
    it('Tier B: returns 401 without JWT (JwtAuthGuard global, route not @Public)', async () => {
      await request(appInstance.app.getHttpServer()).get('/api/v1/divisions').expect(401);
    });

    it('Tier A: returns all divisions for an authenticated USER ordered by order asc', async () => {
      await seedDivision('Premier', { order: 0 });
      await seedDivision('Conference', { order: 1, isActive: false });
      const user = await asUser('list');

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/divisions')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(200);

      const names = res.body.data.map((d: any) => d.name);
      expect(names).toEqual(['Premier', 'Conference']);
    });

    it('Tier A: ?activeOnly=true filters out inactive divisions', async () => {
      await seedDivision('Premier', { order: 0, isActive: true });
      await seedDivision('Conference', { order: 1, isActive: false });
      const user = await asUser('list-active');

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/divisions')
        .query({ activeOnly: 'true' })
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(200);

      const names = res.body.data.map((d: any) => d.name);
      expect(names).toEqual(['Premier']);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /divisions/active
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/divisions/active', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer()).get('/api/v1/divisions/active').expect(401);
    });

    it('Tier A: returns only active divisions', async () => {
      await seedDivision('Premier', { isActive: true });
      await seedDivision('Conference', { isActive: false });
      const user = await asUser('active');

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/divisions/active')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(200);

      expect(res.body.data.every((d: any) => d.isActive)).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /divisions/:id
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/divisions/:id', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/divisions/some-id')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER (lacks VIEW_DIVISIONS)', async () => {
      const user = await asUser('byid-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/divisions/some-id')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets a single division by id', async () => {
      const div = await seedDivision('Premier');
      const admin = await asAdmin('byid-ok');

      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/divisions/${div.id}`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);

      expect(res.body.data.name).toBe('Premier');
      expect(res.body.data._count?.leagues).toBe(0);
    });

    it('Tier C: ADMIN gets 404 for an unknown id', async () => {
      const admin = await asAdmin('byid-404');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/divisions/00000000-0000-0000-0000-000000000000')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /divisions
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/divisions', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/divisions')
        .send({ name: 'NewDiv' })
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('post-403');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/divisions')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .send({ name: 'NewDiv' })
        .expect(403);
    });

    it('Tier A: ADMIN creates a new division', async () => {
      const admin = await asAdmin('post-ok');

      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/divisions')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ name: 'Pro Series', description: 'Top tier' })
        .expect(201);

      expect(res.body.data.name).toBe('Pro Series');
      expect(res.body.data.description).toBe('Top tier');
      expect(res.body.data.isActive).toBe(true);
    });

    it('Tier C: returns 409 when a division with the same name already exists (case-insensitive)', async () => {
      await seedDivision('Premier');
      const admin = await asAdmin('post-conflict');

      await request(appInstance.app.getHttpServer())
        .post('/api/v1/divisions')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ name: 'premier' })
        .expect(409);
    });
  });

  // ---------------------------------------------------------------------------
  // PATCH /divisions/:id
  // ---------------------------------------------------------------------------

  describe('PATCH /api/v1/divisions/:id', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch('/api/v1/divisions/some-id')
        .send({ name: 'Updated' })
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('patch-403');
      await request(appInstance.app.getHttpServer())
        .patch('/api/v1/divisions/some-id')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .send({ name: 'Updated' })
        .expect(403);
    });

    it('Tier A: ADMIN renames a division when no leagues attached', async () => {
      const div = await seedDivision('Premier');
      const admin = await asAdmin('patch-ok');

      const res = await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/divisions/${div.id}`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ name: 'Premier (Renamed)' })
        .expect(200);

      expect(res.body.data.name).toBe('Premier (Renamed)');
    });

    it('Tier C: ADMIN cannot deactivate the last active division (400)', async () => {
      const div = await seedDivision('OnlyOne', { isActive: true });
      const admin = await asAdmin('patch-last-active');

      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/divisions/${div.id}`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ isActive: false })
        .expect(400);
    });
  });
});
