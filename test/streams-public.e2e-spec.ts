import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase } from './test-helpers/db.helper';

describe('StreamsPublic (e2e)', () => {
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

  describe('GET /api/v1/streams/live', () => {
    it('Tier A: public — returns an array (empty in clean DB), no auth required', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/streams/live').expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });

  describe('GET /api/v1/streams/vod', () => {
    it('Tier A: public — returns an array (empty in clean DB), no auth required', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/streams/vod').expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('Tier A: respects ?limit (still empty)', async () => {
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/streams/vod').query({ limit: '5' }).expect(200);
      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });
});
