import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Reputation (e2e)', () => {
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
    return `e2e+rep-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function createUserAndLogin(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `Rep_${label}`,
    });
  }

  // ---------------------------------------------------------------------------
  // GET /reputation/me
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/reputation/me', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/reputation/me')
        .expect(401);
    });

    it('Tier A: lazily creates a reputation row at default 500 (WATCHED tier per current thresholds)', async () => {
      // Service tier thresholds: TRUSTED >= 800, STANDARD >= 600, WATCHED >= 400, else RESTRICTED.
      // Default seed score is 500, which falls into WATCHED (400..599).
      const me = await createUserAndLogin('me-default');

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/reputation/me')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data.userId).toBe(me.user.id);
      expect(res.body.data.reputationScore).toBe(500);
      expect(res.body.data.tier).toBe('WATCHED');

      // Calling again must not duplicate the row.
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/reputation/me')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      const count = await appInstance.prisma.playerReputation.count({ where: { userId: me.user.id } });
      expect(count).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /reputation/me/history
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/reputation/me/history', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/reputation/me/history')
        .expect(401);
    });

    it('Tier A: returns { history: [] } when the user has no reputation row yet', async () => {
      const me = await createUserAndLogin('history-empty');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/reputation/me/history')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data).toEqual({ history: [] });
    });

    it('Tier A: returns history rows ordered desc by createdAt and respects ?limit', async () => {
      const me = await createUserAndLogin('history-rows');

      const rep = await appInstance.prisma.playerReputation.create({
        data: { userId: me.user.id, reputationScore: 500 },
      });

      // Seed 3 history rows.
      for (let i = 0; i < 3; i += 1) {
        await appInstance.prisma.reputationHistory.create({
          data: {
            reputationId: rep.id,
            event: `EVT_${i}`,
            scoreDelta: i + 1,
            scoreBefore: 500 + i,
            scoreAfter: 500 + i + 1,
          },
        });
      }

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/reputation/me/history')
        .query({ limit: '2' })
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.data.history).toHaveLength(2);
      const events = res.body.data.history.map((h: any) => h.event);
      expect(events).toEqual(['EVT_2', 'EVT_1']);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /reputation/:userId
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/reputation/:userId', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/reputation/some-user-id')
        .expect(401);
    });

    it('Tier A: returns the public reputation slice (score + verifiedMatchesCount + tier) for another user', async () => {
      const me = await createUserAndLogin('public-me');
      const target = await createUserAndLogin('public-target');

      // Pre-seed a known reputation for target so we test the read path, not the create path.
      await appInstance.prisma.playerReputation.create({
        data: {
          userId: target.user.id,
          reputationScore: 820,
          verifiedMatchesCount: 12,
        },
      });

      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/reputation/${target.user.id}`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data).toEqual({
        reputationScore: 820,
        verifiedMatchesCount: 12,
        tier: 'TRUSTED',
      });
    });
  });
});
