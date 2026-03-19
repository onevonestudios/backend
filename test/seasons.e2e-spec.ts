import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase, seedCoreForLeaguesAndSeasons } from './test-helpers/db.helper';
import { createAdminUserAndLogin } from './test-helpers/auth.helper';

describe('Seasons (e2e)', () => {
  let appInstance: any;

  beforeAll(async () => {
    appInstance = await createTestApp();
  });

  beforeEach(async () => {
    await cleanDatabase(appInstance.prisma);
    await seedCoreForLeaguesAndSeasons(appInstance.prisma);
  });

  afterAll(async () => {
    await appInstance?.app?.close();
  });

  it('GET /seasons returns 200', async () => {
    const adminLogin = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+seasons-admin-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'E2E Seasons Admin',
    });
    const authHeader = { Authorization: `Bearer ${adminLogin.accessToken}` };

    await request(appInstance.app.getHttpServer())
      .get('/api/v1/seasons')
      .set(authHeader)
      .expect(200)
      .then((res) => {
        expect(res.body.status).toBe(true);
        expect(Array.isArray(res.body.data)).toBe(true);
      });
  });

  it('POST /seasons (admin) creates and can be fetched', async () => {
    const adminEmail = `e2e+seasons-admin-${Date.now()}@example.com`;
    const adminPassword = 'Password!123';
    const adminLogin = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: adminEmail,
      password: adminPassword,
      displayName: 'E2E Seasons Admin',
    });

    const authHeader = { Authorization: `Bearer ${adminLogin.accessToken}` };

    const start = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    const end = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();

    const createRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/seasons')
      .set(authHeader)
      .send({
        name: 'E2E Season',
        year: new Date().getFullYear() + 1,
        quarter: 1,
        startDate: start,
        endDate: end,
      })
      .expect(201);

    expect(createRes.body.status).toBe(true);
    const seasonId = createRes.body.data.id;
    expect(seasonId).toBeDefined();

    const getRes = await request(appInstance.app.getHttpServer())
      .get(`/api/v1/seasons/${seasonId}`)
      .set(authHeader)
      .expect(200);

    expect(getRes.body.status).toBe(true);
    expect(getRes.body.data.id).toBe(seasonId);
  });
});

