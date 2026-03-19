import request from 'supertest';
import { createTestApp } from './test-helpers/app.factory';
import {
  cleanDatabase,
  createLeagueForRegistration,
  seedCoreForLeaguesAndSeasons,
} from './test-helpers/db.helper';
import {
  createAdminUserAndLogin,
  createVerifiedUserAndLogin,
} from './test-helpers/auth.helper';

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

describe('Matches (e2e)', () => {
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

  it('submit-result then confirm', async () => {
    const p1 = await createVerifiedUserAndLogin(
      appInstance.app,
      appInstance.prisma,
      {
        email: `e2e+match-p1-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Player 1',
      },
    );
    const p2 = await createVerifiedUserAndLogin(
      appInstance.app,
      appInstance.prisma,
      {
        email: `e2e+match-p2-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Player 2',
      },
    );

    const league = await createLeagueForRegistration(
      appInstance.prisma,
      'BEGINNER',
    );
    const season = league.leagueSeasons[0];
    expect(season).toBeDefined();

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
        player2Score: 1,
      })
      .expect(201);

    expect(submitRes.body.status).toBe('PENDING');
    const matchResultId = submitRes.body.id;
    expect(matchResultId).toBeDefined();

    const confirmRes = await request(appInstance.app.getHttpServer())
      .put(`/api/v1/matches/results/${matchResultId}/confirm`)
      .set({ Authorization: `Bearer ${p1.accessToken}` })
      .expect(200);

    expect(confirmRes.body.status).toBe('CONFIRMED');
    expect(confirmRes.body.confirmedBy).toBe(p1.user.id);

    // Match listener updates playerStatistics asynchronously; wait for it.
    await waitFor(
      () =>
        appInstance.prisma.playerStatistics.count({
          where: { leagueId: league.id, seasonId: season.id },
        }),
      (count) => count > 0,
    );
  });

  it('can file dispute after OCR auto-confirmed result', async () => {
    const p1 = await createVerifiedUserAndLogin(
      appInstance.app,
      appInstance.prisma,
      {
        email: `e2e+ocr-p1-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'OCR P1',
      },
    );
    const p2 = await createVerifiedUserAndLogin(
      appInstance.app,
      appInstance.prisma,
      {
        email: `e2e+ocr-p2-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'OCR P2',
      },
    );

    const league = await createLeagueForRegistration(
      appInstance.prisma,
      'BEGINNER',
    );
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

    appInstance.scoreScannerState.nextScanResult = {
      player1Score: 3,
      player2Score: 1,
    };

    const screenshotBuffer = Buffer.from('fake-ocr-image');

    const submitRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/matches/submit-result')
      .set({ Authorization: `Bearer ${p1.accessToken}` })
      .field('matchId', match.id)
      .field('player1Score', '3')
      .field('player2Score', '1')
      .attach('screenshot', screenshotBuffer, {
        filename: 'score.png',
        contentType: 'image/png',
      })
      .expect(201);

    expect(submitRes.body.status).toBe('CONFIRMED');
    expect(submitRes.body.ocrDetectedScore).toBe('3-1');

    const matchResultId = submitRes.body.id;

    // Ensure match listener ran before we proceed to dispute/statistics assertions.
    await waitFor(
      () =>
        appInstance.prisma.playerStatistics.count({
          where: { leagueId: league.id, seasonId: season.id },
        }),
      (count) => count > 0,
    );

    const disputeRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/matches/disputes')
      .set({ Authorization: `Bearer ${p2.accessToken}` })
      .send({
        matchResultId,
        reason: 'Score appears to be wrong',
      })
      .expect(201);

    expect(disputeRes.body.status).toBe('PENDING');

    const adminLogin = await createAdminUserAndLogin(
      appInstance.app,
      appInstance.prisma,
      {
        email: `e2e+match-admin-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'OCR Admin',
      },
    );

    const disputesListRes = await request(appInstance.app.getHttpServer())
      .get('/api/v1/matches/disputes')
      .query({ status: 'PENDING' })
      .set({ Authorization: `Bearer ${adminLogin.accessToken}` })
      .expect(200);

    expect(disputesListRes.body.status).toBe(true);
    expect(Array.isArray(disputesListRes.body.data)).toBe(true);
  });

  it('stores OCR detected usernames for screenshot submissions', async () => {
    const p1 = await createVerifiedUserAndLogin(
      appInstance.app,
      appInstance.prisma,
      {
        email: `e2e+ocr-usernames-p1-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Alpha Player',
      },
    );
    const p2 = await createVerifiedUserAndLogin(
      appInstance.app,
      appInstance.prisma,
      {
        email: `e2e+ocr-usernames-p2-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Beta Player',
      },
    );

    const league = await createLeagueForRegistration(
      appInstance.prisma,
      'BEGINNER',
    );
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

    appInstance.scoreScannerState.nextScanResult = {
      player1Score: 4,
      player2Score: 2,
      player1UsernameMatched: 'Alpha Player',
      player2UsernameMatched: 'Beta Player',
    };

    const screenshotBuffer = Buffer.from('fake-ocr-username-image');

    const submitRes = await request(appInstance.app.getHttpServer())
      .post('/api/v1/matches/submit-result')
      .set({ Authorization: `Bearer ${p1.accessToken}` })
      .field('matchId', match.id)
      .field('player1Score', '4')
      .field('player2Score', '2')
      .attach('screenshot', screenshotBuffer, {
        filename: 'score.png',
        contentType: 'image/png',
      })
      .expect(201);

    expect(submitRes.body.status).toBe('CONFIRMED');
    expect(submitRes.body.ocrDetectedScore).toBe('4-2');
    expect(submitRes.body.ocrDetectedPlayer1).toBe('Alpha Player');
    expect(submitRes.body.ocrDetectedPlayer2).toBe('Beta Player');
    expect(submitRes.body.ocrFailureReason).toBeNull();

    const savedResult = await appInstance.prisma.matchResult.findUnique({
      where: { id: submitRes.body.id },
    });

    expect(savedResult).toBeDefined();
    expect(savedResult?.ocrDetectedScore).toBe('4-2');
    expect(savedResult?.ocrDetectedPlayer1).toBe('Alpha Player');
    expect(savedResult?.ocrDetectedPlayer2).toBe('Beta Player');
    expect(savedResult?.ocrFailureReason).toBeNull();

    await waitFor(
      () =>
        appInstance.prisma.matchResult.findUnique({
          where: { id: submitRes.body.id },
        }),
      (result) => Boolean(result?.statisticsProcessedAt),
    );
  });
});
