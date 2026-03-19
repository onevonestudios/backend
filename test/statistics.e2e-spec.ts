import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import {
  cleanDatabase,
  createLeagueForRegistration,
  seedCoreForLeaguesAndSeasons,
} from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

async function waitFor<T>(
  getter: () => Promise<T> | T,
  predicate: (v: T) => boolean,
  timeoutMs = 5000,
): Promise<T> {
  const start = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const value = await getter();
    if (predicate(value)) return value;
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor: timeout after ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('Statistics (e2e)', () => {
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

  it('standings and players/me reflect confirmed match results', async () => {
    const p1 = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+stats-p1-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Stats P1',
    });
    const p2 = await createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: `e2e+stats-p2-${Date.now()}@example.com`,
      password: 'Password!123',
      displayName: 'Stats P2',
    });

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
      .send({ matchId: match.id, player1Score: 3, player2Score: 1 })
      .expect(201);

    const matchResultId = submitRes.body.id;

    await request(appInstance.app.getHttpServer())
      .put(`/api/v1/matches/results/${matchResultId}/confirm`)
      .set({ Authorization: `Bearer ${p1.accessToken}` })
      .expect(200);

    // Match listener updates playerStatistics asynchronously; wait for it.
    await waitFor(
      () =>
        appInstance.prisma.playerStatistics.count({
          where: { leagueId: league.id, seasonId: season.id },
        }),
      (count) => count > 0,
    );

    const standingsRes = await request(appInstance.app.getHttpServer())
      .get(`/api/v1/statistics/leagues/${league.id}/standings`)
      .set({ Authorization: `Bearer ${p1.accessToken}` })
      .expect(200);

    expect(standingsRes.body.league.id).toBe(league.id);
    expect(Array.isArray(standingsRes.body.standings)).toBe(true);
    expect(standingsRes.body.standings.length).toBeGreaterThan(0);

    const myStatsRes = await request(appInstance.app.getHttpServer())
      .get('/api/v1/statistics/players/me')
      .set({ Authorization: `Bearer ${p1.accessToken}` })
      .expect(200);

    expect(Array.isArray(myStatsRes.body)).toBe(true);
    // match.listener should have created at least one PlayerStatistics row.
    expect(myStatsRes.body.length).toBeGreaterThan(0);
  });
});

