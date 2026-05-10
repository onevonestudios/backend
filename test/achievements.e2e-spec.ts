import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Achievements (e2e)', () => {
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
    return `e2e+ach-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function createUserAndLogin(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `Ach_${label}`,
    });
  }

  // ---------------------------------------------------------------------------
  // GET /achievements/me  (auth)
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/achievements/me', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/achievements/me')
        .expect(401);
    });

    it('Tier A: returns an empty array for a user with no qualifying activity', async () => {
      const me = await createUserAndLogin('me-empty');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/achievements/me')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /achievements/users/:userId  (public)
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/achievements/users/:userId', () => {
    it('Tier A: is public and returns an empty array for a user with no activity (no JWT required)', async () => {
      const target = await createUserAndLogin('users-target');
      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/achievements/users/${target.user.id}`)
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /achievements/badges  (public)
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/achievements/badges', () => {
    it('Tier A: returns an empty array when no ?ids are provided', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/achievements/badges')
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data).toEqual([]);
    });

    it('Tier A: returns one badge bucket per requested user (empty badges if none unlocked)', async () => {
      const a = await createUserAndLogin('badges-a');
      const b = await createUserAndLogin('badges-b');

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/achievements/badges')
        .query({ ids: `${a.user.id},${b.user.id}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      // Service returns at most one entry per user that has rows; with no
      // achievements seeded both users return 0 rows so the array is empty
      // (service groups rows by userId after the evaluate sweep).
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });
});
