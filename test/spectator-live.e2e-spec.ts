import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';

describe('SpectatorLive (e2e)', () => {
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

  const FAKE_MATCH_ID = '00000000-0000-0000-0000-000000000000';
  const VALID_SPECTATOR_ID = '11111111-1111-4111-9111-111111111111'; // UUID v4

  // All routes are @Public(); they 404 when there's no live spectator context.

  describe('GET /api/v1/leagues/scores/live/:matchId/chat', () => {
    it('Tier C: 404 for an unknown match id (no live spectator context)', async () => {
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/leagues/scores/live/${FAKE_MATCH_ID}/chat`).expect(404);
    });
  });

  describe('POST /api/v1/leagues/scores/live/:matchId/chat', () => {
    it('Tier C: 404 for an unknown match id', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/leagues/scores/live/${FAKE_MATCH_ID}/chat`)
        .set('x-spectator-id', VALID_SPECTATOR_ID)
        .send({ kind: 'TEXT', text: 'hi' })
        .expect(404);
    });

    it('Tier C: 400 when X-Spectator-Id header is missing', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/leagues/scores/live/${FAKE_MATCH_ID}/chat`)
        .send({ kind: 'TEXT', text: 'hi' })
        .expect(400);
    });
  });

  describe('GET /api/v1/leagues/scores/live/:matchId/poll', () => {
    it('Tier C: 404 for an unknown match id', async () => {
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/leagues/scores/live/${FAKE_MATCH_ID}/poll`).expect(404);
    });
  });

  describe('POST /api/v1/leagues/scores/live/:matchId/poll/vote', () => {
    it('Tier C: 404 for an unknown match id (with valid spectator id)', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/leagues/scores/live/${FAKE_MATCH_ID}/poll/vote`)
        .set('x-spectator-id', VALID_SPECTATOR_ID)
        .send({ choice: 'PLAYER1' })
        .expect(404);
    });

    it('Tier C: 400 with missing X-Spectator-Id header', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/leagues/scores/live/${FAKE_MATCH_ID}/poll/vote`)
        .send({ choice: 'PLAYER1' })
        .expect(400);
    });
  });

  describe('POST /api/v1/leagues/scores/live/:matchId/spectator', () => {
    it('Tier C: 404 for an unknown match id', async () => {
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/leagues/scores/live/${FAKE_MATCH_ID}/spectator`)
        .expect(404);
    });
  });

  describe('GET /api/v1/leagues/scores/live/:matchId  (live context)', () => {
    it('Tier C: 404 for an unknown match id', async () => {
      await request(appInstance.app.getHttpServer())
        .get(`/api/v1/leagues/scores/live/${FAKE_MATCH_ID}`).expect(404);
    });
  });
});
