import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('MatchProof (e2e)', () => {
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
    return `e2e+mp-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function asUser(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `MPUsr_${label}`,
    });
  }

  // Note: full happy-path proof submission requires a complete MatchRoom + Match
  // setup (league, season, two players, fixture). That's exercised end-to-end
  // by `scores.e2e-spec.ts`. Here we cover what is independently testable from
  // this controller's surface: auth gate and 404 path on unknown room.

  // ---------------------------------------------------------------------------
  // POST /match-proofs/:matchRoomId/submit
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/match-proofs/:matchRoomId/submit', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/match-proofs/some-room-id/submit')
        .field('proofType', 'SCREENSHOT')
        .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), { filename: 'shot.jpg', contentType: 'image/jpeg' })
        .expect(401);
    });

    it('Tier C: returns 404 when matchRoomId does not exist', async () => {
      const me = await asUser('submit-404');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/match-proofs/00000000-0000-0000-0000-000000000000/submit')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .field('proofType', 'SCREENSHOT')
        .attach('file', Buffer.from([0xff, 0xd8, 0xff, 0xd9]), { filename: 'shot.jpg', contentType: 'image/jpeg' })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // POST /match-proofs/:matchRoomId/submit-replay-proof
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/match-proofs/:matchRoomId/submit-replay-proof', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/match-proofs/some-room-id/submit-replay-proof')
        .expect(401);
    });

    it('Tier C: returns 404 when matchRoomId does not exist', async () => {
      const me = await asUser('replay-404');
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/match-proofs/00000000-0000-0000-0000-000000000000/submit-replay-proof')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // GET /match-proofs/:matchRoomId
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/match-proofs/:matchRoomId', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/match-proofs/some-room-id')
        .expect(401);
    });

    it('Tier A: returns an empty list for a (matchRoom-less) id (service uses findMany, no NotFound)', async () => {
      const me = await asUser('get-empty');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/match-proofs/00000000-0000-0000-0000-000000000000')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toHaveLength(0);
    });
  });
});
