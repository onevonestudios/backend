import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('MatchReview (Admin) (e2e)', () => {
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
    return `e2e+mr-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function asUser(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `MRUsr_${label}`,
    });
  }

  async function asAdmin(label: string) {
    return createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `MRAdm_${label}`,
      role: 'ADMIN',
    });
  }

  const FAKE_ROOM = '00000000-0000-0000-0000-000000000000';
  const FAKE_STREAM = '00000000-0000-0000-0000-000000000001';

  // ---------------------------------------------------------------------------
  // GET /admin/match-reviews
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/admin/match-reviews', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-reviews')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('queue-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-reviews')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets a paginated review queue (empty in clean DB)', async () => {
      const admin = await asAdmin('queue-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-reviews')
        .query({ page: '1', limit: '10' })
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data).toMatchObject({ items: [], total: 0, page: 1, limit: 10 });
    });
  });

  // ---------------------------------------------------------------------------
  // GET /admin/match-reviews/pending-count
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/admin/match-reviews/pending-count', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-reviews/pending-count')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('count-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-reviews/pending-count')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets the pending count (0 in clean DB)', async () => {
      const admin = await asAdmin('count-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-reviews/pending-count')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data).toEqual({ count: 0 });
    });
  });

  // ---------------------------------------------------------------------------
  // GET /admin/match-reviews/pipeline-config
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/admin/match-reviews/pipeline-config', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-reviews/pipeline-config')
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('pipe-403');
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-reviews/pipeline-config')
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier A: ADMIN gets the pipeline config flags (no secrets)', async () => {
      const admin = await asAdmin('pipe-ok');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/admin/match-reviews/pipeline-config')
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data).toHaveProperty('vodAnalysisEnabled');
    });
  });

  // ---------------------------------------------------------------------------
  // GET /admin/match-reviews/:matchRoomId
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/admin/match-reviews/:matchRoomId', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/admin/match-reviews/${FAKE_ROOM}`)
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('detail-403');
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/admin/match-reviews/${FAKE_ROOM}`)
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier C: ADMIN gets 404 when the matchRoomId does not exist', async () => {
      const admin = await asAdmin('detail-404');
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/admin/match-reviews/${FAKE_ROOM}`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /admin/match-reviews/:matchRoomId/refresh-replay-links
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/admin/match-reviews/:matchRoomId/refresh-replay-links', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-reviews/${FAKE_ROOM}/refresh-replay-links`)
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('refresh-403');
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-reviews/${FAKE_ROOM}/refresh-replay-links`)
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier C: ADMIN gets 404 when the matchRoomId does not exist', async () => {
      const admin = await asAdmin('refresh-404');
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-reviews/${FAKE_ROOM}/refresh-replay-links`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /admin/match-reviews/:matchRoomId/reanalyze-vod
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/admin/match-reviews/:matchRoomId/reanalyze-vod', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-reviews/${FAKE_ROOM}/reanalyze-vod`)
        .send({})
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('reanalyze-403');
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-reviews/${FAKE_ROOM}/reanalyze-vod`)
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .send({})
        .expect(403);
    });

    it('Tier C: ADMIN gets 404 when the matchRoomId does not exist', async () => {
      const admin = await asAdmin('reanalyze-404');
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-reviews/${FAKE_ROOM}/reanalyze-vod`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({})
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // PATCH /admin/match-reviews/:matchRoomId/streams/:streamId/vod-kickoff-offset
  // ---------------------------------------------------------------------------

  describe('PATCH /api/v1/admin/match-reviews/:matchRoomId/streams/:streamId/vod-kickoff-offset', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/admin/match-reviews/${FAKE_ROOM}/streams/${FAKE_STREAM}/vod-kickoff-offset`)
        .send({ vodKickoffOffsetOverrideSec: 5 })
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('offset-403');
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/admin/match-reviews/${FAKE_ROOM}/streams/${FAKE_STREAM}/vod-kickoff-offset`)
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .send({ vodKickoffOffsetOverrideSec: 5 })
        .expect(403);
    });

    // Note: the controller's "400 when vodKickoffOffsetOverrideSec is missing" branch
    // is unreachable through the global ValidationPipe with transform:true, because
    // class-transformer instantiates `UpdateStreamVodKickoffDto` and the optional
    // `vodKickoffOffsetOverrideSec` field ends up present (as undefined) on the body.
    // We verify the route still returns 404 below; the documented 400 branch is dead
    // code under the current pipe configuration and should be replaced with explicit
    // null/value validation in a follow-up.

    it('Tier C: ADMIN gets 404 when the stream does not exist for the room', async () => {
      const admin = await asAdmin('offset-404');
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/admin/match-reviews/${FAKE_ROOM}/streams/${FAKE_STREAM}/vod-kickoff-offset`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .send({ vodKickoffOffsetOverrideSec: 5 })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /admin/match-reviews/:matchRoomId/reassess-risk
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/admin/match-reviews/:matchRoomId/reassess-risk', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-reviews/${FAKE_ROOM}/reassess-risk`)
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('reassess-403');
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-reviews/${FAKE_ROOM}/reassess-risk`)
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .expect(403);
    });

    it('Tier C: ADMIN gets 404 when the matchRoomId does not exist', async () => {
      const admin = await asAdmin('reassess-404');
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/admin/match-reviews/${FAKE_ROOM}/reassess-risk`)
        .set({ Authorization: `Bearer ${admin.accessToken}` })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // PATCH /admin/match-reviews/:matchRoomId/decide
  // ---------------------------------------------------------------------------

  describe('PATCH /api/v1/admin/match-reviews/:matchRoomId/decide', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/admin/match-reviews/${FAKE_ROOM}/decide`)
        .send({ decision: 'APPROVED' })
        .expect(401);
    });

    it('Tier B: returns 403 for a normal USER', async () => {
      const user = await asUser('decide-403');
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/admin/match-reviews/${FAKE_ROOM}/decide`)
        .set({ Authorization: `Bearer ${user.accessToken}` })
        .send({ decision: 'APPROVED' })
        .expect(403);
    });
  });
});
