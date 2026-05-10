import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('MatchRoom (e2e)', () => {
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
  const FAKE_ROOM_CODE = 'AAAAAA';
  const uniq = (l: string) => `e2e+mr-${l}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  const asUser = (l: string) =>
    createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniq(l), password: 'Password!123', displayName: `MRUsr_${l}`,
    });

  describe('POST /api/v1/match-rooms/join', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/match-rooms/join').send({ roomCode: FAKE_ROOM_CODE }).expect(401);
    });
    it('Tier C: 4xx for an unknown room code', async () => {
      const u = await asUser('join');
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/match-rooms/join').set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ roomCode: FAKE_ROOM_CODE });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('POST /api/v1/match-rooms/end', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post('/api/v1/match-rooms/end')
        .send({ roomCode: FAKE_ROOM_CODE, player1Score: 1, player2Score: 0 })
        .expect(401);
    });
    it('Tier C: 4xx for an unknown room code', async () => {
      const u = await asUser('end');
      const res = await request(appInstance.app.getHttpServer())
        .post('/api/v1/match-rooms/end').set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ roomCode: FAKE_ROOM_CODE, player1Score: 1, player2Score: 0 });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('POST /api/v1/match-rooms/:roomCode/confirm-score', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/confirm-score`)
        .send({ player1Score: 1, player2Score: 0 }).expect(401);
    });
    it('Tier C: 4xx for unknown room', async () => {
      const u = await asUser('confirm');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/confirm-score`)
        .set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ player1Score: 1, player2Score: 0 });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('GET /api/v1/match-rooms/match/:matchId', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/match-rooms/match/${FAKE_ID}`).expect(401);
    });
    it('Tier A/C: USER gets 200 with null body for unknown matchId (service returns null, no NotFound)', async () => {
      const u = await asUser('getbymatch');
      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/match-rooms/match/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` })
        .expect(200);
      expect(res.body.status).toBe(true);
      expect(res.body.data ?? null).toBeNull();
    });
  });

  describe('POST /api/v1/match-rooms/ensure/:matchId', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/ensure/${FAKE_ID}`).expect(401);
    });
    it('Tier C: 4xx for unknown matchId', async () => {
      const u = await asUser('ensure');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/ensure/${FAKE_ID}`)
        .set({ Authorization: `Bearer ${u.accessToken}` });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('GET /api/v1/match-rooms/:roomCode/stream-gate', () => {
    it('Tier A: public, no token required (returns 4xx for unknown room)', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/stream-gate`);
      expect([200, 400, 404]).toContain(res.status);
    });
  });

  describe('POST /api/v1/match-rooms/:roomCode/stream-activation', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/stream-activation`)
        .send({ platform: 'TWITCH' }).expect(401);
    });
    it('Tier C: 4xx for unknown room', async () => {
      const u = await asUser('activate');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/stream-activation`)
        .set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ platform: 'TWITCH' });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('POST /api/v1/match-rooms/:roomCode/leave', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/leave`).expect(401);
    });
    it('Tier C: 4xx for unknown room', async () => {
      const u = await asUser('leave');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/leave`)
        .set({ Authorization: `Bearer ${u.accessToken}` });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('POST /api/v1/match-rooms/:roomCode/start', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/start`).expect(401);
    });
    it('Tier C: 4xx for unknown room', async () => {
      const u = await asUser('start');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/start`)
        .set({ Authorization: `Bearer ${u.accessToken}` });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('POST /api/v1/match-rooms/:roomCode/refresh-replays', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/refresh-replays`).expect(401);
    });
    it('Tier C: 4xx for unknown room', async () => {
      const u = await asUser('refresh');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/refresh-replays`)
        .set({ Authorization: `Bearer ${u.accessToken}` });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('POST /api/v1/match-rooms/:roomCode/confirm-team', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/confirm-team`)
        .send({ clubKey: 'someClubKey' }).expect(401);
    });
    it('Tier C: 4xx for unknown room', async () => {
      const u = await asUser('team');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/confirm-team`)
        .set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ clubKey: 'k' });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('PATCH /api/v1/match-rooms/:roomCode/stream-presentation', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/stream-presentation`)
        .send({ side: 'HOME' }).expect(401);
    });
    it('Tier C: 4xx for unknown room', async () => {
      const u = await asUser('present');
      const res = await request(appInstance.app.getHttpServer())
        .patch(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/stream-presentation`)
        .set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ side: 'HOME' });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('POST /api/v1/match-rooms/:roomCode/stream', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/stream`)
        .send({ streamUrl: 'https://twitch.tv/example' }).expect(401);
    });
    it('Tier C: 4xx for unknown room', async () => {
      const u = await asUser('submit-stream');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/match-rooms/${FAKE_ROOM_CODE}/stream`)
        .set({ Authorization: `Bearer ${u.accessToken}` })
        .send({ streamUrl: 'https://twitch.tv/example' });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('GET /api/v1/match-rooms/:roomCode  (room details)', () => {
    it('Tier B: 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/match-rooms/${FAKE_ROOM_CODE}`).expect(401);
    });
    it('Tier C: 4xx for unknown roomCode', async () => {
      const u = await asUser('details');
      const res = await request(appInstance.app.getHttpServer())
        .get(`/api/v1/match-rooms/${FAKE_ROOM_CODE}`)
        .set({ Authorization: `Bearer ${u.accessToken}` });
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });
});
