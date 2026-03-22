import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import { cleanDatabase, createLeagueForRegistration, seedCoreForLeaguesAndSeasons } from './test-helpers/db.helper';
import { createAdminUserAndLogin, createVerifiedUserAndLogin } from './test-helpers/auth.helper';

async function waitFor<T>(
  getter: () => Promise<T> | T,
  predicate: (value: T) => boolean,
  timeoutMs = 5000,
): Promise<T> {
  const start = Date.now();

  // eslint-disable-next-line no-constant-condition
  while (true) {
    const value = await getter();
    if (predicate(value)) {
      return value;
    }

    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor: timeout after ${timeoutMs}ms`);
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('Ranking (e2e)', () => {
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

  it('admin can update thresholds and set a user rank by total points', async () => {
    const admin = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+ranking-admin-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Ranking Admin',
    });
    const player = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+ranking-player-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Ranking Player',
    });

    const thresholdsPayload = {
      thresholds: [
        { tier: 'BEGINNER', minPoints: 0, maxPoints: 2 },
        { tier: 'INTERMEDIATE', minPoints: 3, maxPoints: 5 },
        { tier: 'ADVANCED', minPoints: 6, maxPoints: 8 },
        { tier: 'ELITE', minPoints: 9, maxPoints: null },
      ],
    };

    const updateThresholdsRes = await request(appInstance.app.getHttpServer())
      .put('/api/v1/ranking/thresholds')
      .set({ Authorization: `Bearer ${admin.accessToken}` })
      .send(thresholdsPayload)
      .expect(200);

    expect(updateThresholdsRes.body.status).toBe(true);
    expect(updateThresholdsRes.body.data).toHaveLength(4);

    const setRankRes = await request(appInstance.app.getHttpServer())
      .put(`/api/v1/users/${player.user.id}/skill-tier`)
      .set({ Authorization: `Bearer ${admin.accessToken}` })
      .send({ rankPoints: 9 })
      .expect(200);

    expect(setRankRes.body.status).toBe(true);
    expect(setRankRes.body.data.skillTier).toBe('ELITE');
    expect(setRankRes.body.data.rankPoints).toBe(9);
  });

  it('promotes users automatically from competitive points without demoting them', async () => {
    const admin = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+ranking-threshold-admin-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Threshold Admin',
    });
    const p1 = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+ranking-p1-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Rank P1',
    });
    const p2 = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+ranking-p2-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Rank P2',
    });

    await request(appInstance.app.getHttpServer())
      .put('/api/v1/ranking/thresholds')
      .set({ Authorization: `Bearer ${admin.accessToken}` })
      .send({
        thresholds: [
          { tier: 'BEGINNER', minPoints: 0, maxPoints: 2 },
          { tier: 'INTERMEDIATE', minPoints: 3, maxPoints: 5 },
          { tier: 'ADVANCED', minPoints: 6, maxPoints: 8 },
          { tier: 'ELITE', minPoints: 9, maxPoints: null },
        ],
      })
      .expect(200);

    const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER');
    const season = league.leagueSeasons[0];

    const match = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: season.id,
        player1Id: p1.user.id,
        player2Id: p2.user.id,
        scheduledDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
        status: 'SCHEDULED',
      },
    });

    const submitRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/matches/submit-result')
      .set({ Authorization: `Bearer ${p1.accessToken}` })
      .send({
        matchId: match.id,
        player1Score: 2,
        player2Score: 0,
      })
      .expect(201);

    await request(appInstance.app.getHttpServer())
      .put(`/api/v1/matches/results/${submitRes.body.id}/confirm`)
      .set({ Authorization: `Bearer ${p1.accessToken}` })
      .expect(200);

    const rankedUser = await waitFor(
      () =>
        appInstance.prisma.user.findUnique({
          where: { id: p1.user.id },
          select: { skillTier: true, rankPointsTotal: true },
        }),
      (value) => value?.skillTier === 'INTERMEDIATE' && value.rankPointsTotal === 3,
    );

    expect(rankedUser?.skillTier).toBe('INTERMEDIATE');
    expect(rankedUser?.rankPointsTotal).toBe(3);
  });

  it('preserves admin rank adjustment when competitive points are recalculated', async () => {
    const admin = await createAdminUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+ranking-adjust-admin-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Adjustment Admin',
    });
    const p1 = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+ranking-adjust-p1-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Adjustment P1',
    });
    const p2 = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+ranking-adjust-p2-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Adjustment P2',
    });

    await request(appInstance.app.getHttpServer())
      .put('/api/v1/ranking/thresholds')
      .set({ Authorization: `Bearer ${admin.accessToken}` })
      .send({
        thresholds: [
          { tier: 'BEGINNER', minPoints: 0, maxPoints: 2 },
          { tier: 'INTERMEDIATE', minPoints: 3, maxPoints: 5 },
          { tier: 'ADVANCED', minPoints: 6, maxPoints: 8 },
          { tier: 'ELITE', minPoints: 9, maxPoints: null },
        ],
      })
      .expect(200);

    await request(appInstance.app.getHttpServer())
      .put(`/api/v1/users/${p1.user.id}/skill-tier`)
      .set({ Authorization: `Bearer ${admin.accessToken}` })
      .send({ rankPoints: 6 })
      .expect(200);

    const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER');
    const season = league.leagueSeasons[0];

    const match = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: season.id,
        player1Id: p1.user.id,
        player2Id: p2.user.id,
        scheduledDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
        status: 'SCHEDULED',
      },
    });

    const submitRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/matches/submit-result')
      .set({ Authorization: `Bearer ${p1.accessToken}` })
      .send({
        matchId: match.id,
        player1Score: 1,
        player2Score: 0,
      })
      .expect(201);

    await request(appInstance.app.getHttpServer())
      .put(`/api/v1/matches/results/${submitRes.body.id}/confirm`)
      .set({ Authorization: `Bearer ${p1.accessToken}` })
      .expect(200);

    const rankedUser = await waitFor(
      () =>
        appInstance.prisma.user.findUnique({
          where: { id: p1.user.id },
          select: {
            skillTier: true,
            rankPointsCompetitive: true,
            rankPointsAdjustment: true,
            rankPointsTotal: true,
          },
        }),
      (value) =>
        value?.skillTier === 'ELITE' &&
        value.rankPointsCompetitive === 3 &&
        value.rankPointsAdjustment === 6 &&
        value.rankPointsTotal === 9,
    );

    expect(rankedUser?.rankPointsCompetitive).toBe(3);
    expect(rankedUser?.rankPointsAdjustment).toBe(6);
    expect(rankedUser?.rankPointsTotal).toBe(9);
    expect(rankedUser?.skillTier).toBe('ELITE');
  });
});
