import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import {
  cleanDatabase,
  createLeagueForRegistration,
  createUsersWithSkillTier,
  seedCoreForLeaguesAndSeasons,
} from './test-helpers/db.helper';

import { SkillTier } from '@prisma/client';
import { createAdminUserAndLogin } from './test-helpers/auth.helper';

describe('Leagues (e2e)', () => {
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

  it('admin can create league, open registration, and player can register', async () => {
    const adminLogin = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+leagues-admin-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'E2E Leagues Admin',
    });
    const adminAuthHeader = { Authorization: `Bearer ${adminLogin.accessToken}` };

    const division = await appInstance.prisma.division.findUnique({ where: { name: 'Conference' } });
    expect(division).toBeTruthy();

    const seasonStart = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const seasonEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const createRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/leagues')
      .set(adminAuthHeader)
      .send({
        name: 'E2E League',
        tiers: ['BEGINNER'],
        divisionId: division!.id,
        gameVersion: 'FC25',
        seasonStartDate: seasonStart,
        seasonEndDate: seasonEnd,
        description: 'Created by e2e test',
      })
      .expect(201);

    const leagueId = createRes.body.data?.id ?? createRes.body.id ?? createRes.body.league?.id;
    expect(leagueId).toBeDefined();

    await request(appInstance.app.getHttpServer())
      .put(`/api/v1/leagues/${leagueId}/status`)
      .set(adminAuthHeader)
      .send({ status: 'REGISTRATION_OPEN' })
      .expect(200);

    const [player] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+leagues-player-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'E2E Player',
        skillTier: 'BEGINNER' as SkillTier,
      },
    ]);

    const loginRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: player.email!, password: 'Password!123' })
      .expect(200);

    const playerAuthHeader = { Authorization: `Bearer ${loginRes.body.data.accessToken}` };

    const registerRes = await request(appInstance.app.getHttpServer())
      .post(`/api/v1/leagues/${leagueId}/register`)
      .set(playerAuthHeader)
      .send({})
      .expect(201);

    expect(registerRes.body.status).toBeDefined();
  });

  it('GET /leagues returns created league when allSeasons=true', async () => {
    const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER');
    // Flip league off DRAFT is already set in helper to REGISTRATION_OPEN.

    const adminLogin = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+leagues-admin2-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'E2E Leagues Admin 2',
    });

    const adminAuthHeader = { Authorization: `Bearer ${adminLogin.accessToken}` };

    const listRes = await request(appInstance.app.getHttpServer())
      .get('/api/v1/leagues')
      .query({ allSeasons: 'true' })
      .set(adminAuthHeader)
      .expect(200);

    expect(listRes.body.status).toBe(true);
    const payload = listRes.body.data;
    const leagues = Array.isArray(payload) ? payload : payload?.data;
    expect(Array.isArray(leagues)).toBe(true);
    const found = leagues.find((l: any) => l.id === league.id);
    expect(found).toBeTruthy();
  });
});

