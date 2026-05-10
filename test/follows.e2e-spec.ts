import request from 'supertest';
import { LeagueStatus, SkillTier } from '@prisma/client';
import { createTestApp } from './test-helpers/app.factory';
import {
  cleanDatabase,
  createLeagueForRegistration,
  seedCoreForLeaguesAndSeasons,
} from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Follows (e2e)', () => {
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

  function uniqueEmail(label: string) {
    return `e2e+follows-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function createUserAndLogin(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `Follows_${label}`,
    });
  }

  // ---------------------------------------------------------------------------
  // GET /follows/me
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/follows/me', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer()).get('/api/v1/follows/me').expect(401);
    });

    it('Tier A: returns empty follow lists for a fresh user', async () => {
      const me = await createUserAndLogin('me-empty');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/follows/me')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data.followedPlayerIds).toEqual([]);
      expect(res.body.data.followedLeagueIds).toEqual([]);
      expect(res.body.data.players).toEqual([]);
      expect(res.body.data.leagues).toEqual([]);
    });

    it('Tier A: lists followed players and leagues with hydrated metadata', async () => {
      await seedCoreForLeaguesAndSeasons(appInstance.prisma);

      const me = await createUserAndLogin('me-list');
      const target = await createUserAndLogin('me-target');
      const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER' as SkillTier);

      const auth = { Authorization: `Bearer ${me.accessToken}` };

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/players/${target.user.id}`)
        .set(auth)
        .expect(201);

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/leagues/${league.id}`)
        .set(auth)
        .expect(201);

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/follows/me')
        .set(auth)
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data.followedPlayerIds).toContain(target.user.id);
      expect(res.body.data.followedLeagueIds).toContain(league.id);

      expect(res.body.data.players).toHaveLength(1);
      expect(res.body.data.players[0]).toMatchObject({
        id: target.user.id,
        displayName: expect.stringMatching(/^Follows_me-target/),
      });

      expect(res.body.data.leagues).toHaveLength(1);
      expect(res.body.data.leagues[0]).toMatchObject({
        id: league.id,
        name: expect.any(String),
        status: LeagueStatus.REGISTRATION_OPEN,
      });
    });
  });

  // ---------------------------------------------------------------------------
  // POST /follows/players/:userId
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/follows/players/:userId', () => {
    it('Tier B: returns 401 without JWT', async () => {
      const target = await createUserAndLogin('player-401-target');
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/players/${target.user.id}`)
        .expect(401);
    });

    it('Tier A: follows another player and returns following:true', async () => {
      const me = await createUserAndLogin('player-happy-me');
      const target = await createUserAndLogin('player-happy-target');

      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/players/${target.user.id}`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(201);

      expect(res.body.status).toBe(true);
      expect(res.body.data).toEqual({ following: true });

      const row = await appInstance.prisma.userFollowPlayer.findUnique({
        where: {
          followerUserId_followedUserId: {
            followerUserId: me.user.id,
            followedUserId: target.user.id,
          },
        },
      });
      expect(row).toBeTruthy();
    });

    it('Tier A: is idempotent — following the same player twice succeeds and creates one row', async () => {
      const me = await createUserAndLogin('player-idem-me');
      const target = await createUserAndLogin('player-idem-target');
      const auth = { Authorization: `Bearer ${me.accessToken}` };

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/players/${target.user.id}`)
        .set(auth)
        .expect(201);

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/players/${target.user.id}`)
        .set(auth)
        .expect(201);

      const count = await appInstance.prisma.userFollowPlayer.count({
        where: { followerUserId: me.user.id, followedUserId: target.user.id },
      });
      expect(count).toBe(1);
    });

    it('Tier C: returns 400 when a user tries to follow themselves', async () => {
      const me = await createUserAndLogin('player-self');
      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/players/${me.user.id}`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(400);

      expect(res.body.message ?? res.body.error).toMatch(/cannot follow yourself/i);
    });

    it('Tier C: returns 404 when the target player does not exist', async () => {
      const me = await createUserAndLogin('player-404');
      // A syntactically-valid but unused UUID.
      const ghostId = '00000000-0000-0000-0000-000000000000';

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/players/${ghostId}`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // DELETE /follows/players/:userId
  // ---------------------------------------------------------------------------

  describe('DELETE /api/v1/follows/players/:userId', () => {
    it('Tier B: returns 401 without JWT', async () => {
      const target = await createUserAndLogin('player-del-401-target');
      await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/follows/players/${target.user.id}`)
        .expect(401);
    });

    it('Tier A: unfollows a previously-followed player and returns following:false', async () => {
      const me = await createUserAndLogin('player-del-me');
      const target = await createUserAndLogin('player-del-target');
      const auth = { Authorization: `Bearer ${me.accessToken}` };

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/players/${target.user.id}`)
        .set(auth)
        .expect(201);

      const res = await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/follows/players/${target.user.id}`)
        .set(auth)
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data).toEqual({ following: false });

      const row = await appInstance.prisma.userFollowPlayer.findUnique({
        where: {
          followerUserId_followedUserId: {
            followerUserId: me.user.id,
            followedUserId: target.user.id,
          },
        },
      });
      expect(row).toBeNull();
    });

    it('Tier C: is idempotent — deleting a non-existent follow returns 200', async () => {
      const me = await createUserAndLogin('player-del-idem-me');
      const target = await createUserAndLogin('player-del-idem-target');

      const res = await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/follows/players/${target.user.id}`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.data).toEqual({ following: false });
    });
  });

  // ---------------------------------------------------------------------------
  // POST /follows/leagues/:leagueId
  // ---------------------------------------------------------------------------

  describe('POST /api/v1/follows/leagues/:leagueId', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await seedCoreForLeaguesAndSeasons(appInstance.prisma);
      const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER' as SkillTier);
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/leagues/${league.id}`)
        .expect(401);
    });

    it('Tier A: follows a league and returns following:true', async () => {
      await seedCoreForLeaguesAndSeasons(appInstance.prisma);
      const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER' as SkillTier);
      const me = await createUserAndLogin('league-happy');

      const res = await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/leagues/${league.id}`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(201);

      expect(res.body.status).toBe(true);
      expect(res.body.data).toEqual({ following: true });

      const row = await appInstance.prisma.userFollowLeague.findUnique({
        where: {
          followerUserId_leagueId: {
            followerUserId: me.user.id,
            leagueId: league.id,
          },
        },
      });
      expect(row).toBeTruthy();
    });

    it('Tier A: is idempotent — following the same league twice succeeds and creates one row', async () => {
      await seedCoreForLeaguesAndSeasons(appInstance.prisma);
      const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER' as SkillTier);
      const me = await createUserAndLogin('league-idem');
      const auth = { Authorization: `Bearer ${me.accessToken}` };

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/leagues/${league.id}`)
        .set(auth)
        .expect(201);

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/leagues/${league.id}`)
        .set(auth)
        .expect(201);

      const count = await appInstance.prisma.userFollowLeague.count({
        where: { followerUserId: me.user.id, leagueId: league.id },
      });
      expect(count).toBe(1);
    });

    it('Tier C: returns 404 when the league does not exist', async () => {
      const me = await createUserAndLogin('league-404');
      const ghostId = '00000000-0000-0000-0000-000000000000';

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/leagues/${ghostId}`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(404);
    });
  });

  // ---------------------------------------------------------------------------
  // DELETE /follows/leagues/:leagueId
  // ---------------------------------------------------------------------------

  describe('DELETE /api/v1/follows/leagues/:leagueId', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await seedCoreForLeaguesAndSeasons(appInstance.prisma);
      const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER' as SkillTier);
      await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/follows/leagues/${league.id}`)
        .expect(401);
    });

    it('Tier A: unfollows a previously-followed league and returns following:false', async () => {
      await seedCoreForLeaguesAndSeasons(appInstance.prisma);
      const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER' as SkillTier);
      const me = await createUserAndLogin('league-del-me');
      const auth = { Authorization: `Bearer ${me.accessToken}` };

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/leagues/${league.id}`)
        .set(auth)
        .expect(201);

      const res = await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/follows/leagues/${league.id}`)
        .set(auth)
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(res.body.data).toEqual({ following: false });

      const row = await appInstance.prisma.userFollowLeague.findUnique({
        where: {
          followerUserId_leagueId: {
            followerUserId: me.user.id,
            leagueId: league.id,
          },
        },
      });
      expect(row).toBeNull();
    });

    it('Tier C: is idempotent — deleting a non-existent league follow returns 200', async () => {
      const me = await createUserAndLogin('league-del-idem');
      const ghostId = '00000000-0000-0000-0000-000000000000';

      const res = await request(appInstance.app.getHttpServer())
        .delete(`/api/v1/follows/leagues/${ghostId}`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.data).toEqual({ following: false });
    });
  });
});
