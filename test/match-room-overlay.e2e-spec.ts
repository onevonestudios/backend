import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('MatchRoomOverlay (e2e)', () => {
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

  const uniq = (l: string) => `e2e+mro-${l}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;

  describe('POST /api/v1/match-rooms/:roomCode/overlay-token', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/match-rooms/ABCDEF/overlay-token').expect(401);
    });

    it('Tier C: USER without a real match room gets a non-2xx error (room not found / not a participant)', async () => {
      const u = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
        email: uniq('issue-404'), password: 'Password!123', displayName: 'OvlUsr',
      });
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/match-rooms/ABCDEF/overlay-token')
        .set({ Authorization: `Bearer ${u.accessToken}` });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('GET /api/v1/match-rooms/overlay/data', () => {
    it('Tier C: returns 400 when no Bearer authorization header is provided', async () => {
      await request(appInstance.app.getHttpServer())
        .get('/api/v1/match-rooms/overlay/data').expect(400);
    });

    it('Tier C: returns non-2xx with an invalid Bearer overlay token', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/match-rooms/overlay/data')
        .set('Authorization', 'Bearer not-a-real-overlay-jwt-token');
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });
});
