import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';

describe('Health (e2e)', () => {
  const healthPath = '/api/v1/health';

  let appInstance: any = null;

  beforeAll(async () => {
    appInstance = await createTestApp();
  });

  afterAll(async () => {
    await appInstance?.app.close();
  });

  it(`${healthPath} returns ok`, async () => {
    const res = await request(appInstance!.app.getHttpServer())
      .get(healthPath)
      .expect(200);

    expect(res.body.status).toBe('ok');
    expect(res.body.timestamp).toBeDefined();
  });
});
