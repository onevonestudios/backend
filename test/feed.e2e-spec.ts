import request from 'supertest';
import { AnnouncementScope, SkillTier } from '@prisma/client';
import { createTestApp } from './test-helpers/app.factory';
import {
  cleanDatabase,
  createLeagueForRegistration,
  seedCoreForLeaguesAndSeasons,
} from './test-helpers/db.helper';
import { createVerifiedUserAndLogin } from './test-helpers/auth.helper';

describe('Feed (e2e)', () => {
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
    return `e2e+feed-${label}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.com`;
  }

  async function createUserAndLogin(label: string) {
    return createVerifiedUserAndLogin(appInstance.app, appInstance.prisma, {
      email: uniqueEmail(label),
      password: 'Password!123',
      displayName: `Feed_${label}`,
    });
  }

  // ---------------------------------------------------------------------------
  // GET /feed
  // ---------------------------------------------------------------------------

  describe('GET /api/v1/feed', () => {
    it('Tier B: returns 401 without JWT', async () => {
      await request(appInstance.app.getHttpServer()).get('/api/v1/feed').expect(401);
    });

    it('Tier A: returns an empty list for a user following nothing', async () => {
      const me = await createUserAndLogin('empty');
      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/feed')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toHaveLength(0);
    });

    it('Tier A: returns LEAGUE_UPDATE items for league announcements when user follows the league', async () => {
      await seedCoreForLeaguesAndSeasons(appInstance.prisma);
      const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER' as SkillTier);
      const me = await createUserAndLogin('league-update');

      // Follow the league via the public follow endpoint to also exercise integration.
      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/leagues/${league.id}`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(201);

      const announcement = await appInstance.prisma.announcement.create({
        data: {
          title: 'Match-day reminder',
          body: 'Kickoff in 1 hour.',
          scope: AnnouncementScope.LEAGUE,
          leagueId: league.id,
        },
      });

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/feed')
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.status).toBe(true);
      const ids = res.body.data.map((item: any) => item.id);
      expect(ids).toContain(`announcement-${announcement.id}`);
      const item = res.body.data.find((i: any) => i.id === `announcement-${announcement.id}`);
      expect(item.type).toBe('LEAGUE_UPDATE');
      expect(item.title).toBe('Match-day reminder');
      expect(item.linkUrl).toBe(`/league/${league.id}`);
    });

    it('Tier C: clamps ?limit between 1 and 50 (returns at most safeLimit items)', async () => {
      await seedCoreForLeaguesAndSeasons(appInstance.prisma);
      const league = await createLeagueForRegistration(appInstance.prisma, 'BEGINNER' as SkillTier);
      const me = await createUserAndLogin('limit');

      await request(appInstance.app.getHttpServer())
        .post(`/api/v1/follows/leagues/${league.id}`)
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(201);

      // Seed 3 announcements; with limit=2 we expect at most 2.
      for (let i = 0; i < 3; i += 1) {
        await appInstance.prisma.announcement.create({
          data: {
            title: `A${i}`,
            body: `B${i}`,
            scope: AnnouncementScope.LEAGUE,
            leagueId: league.id,
          },
        });
      }

      const res = await request(appInstance.app.getHttpServer())
        .get('/api/v1/feed')
        .query({ limit: '2' })
        .set({ Authorization: `Bearer ${me.accessToken}` })
        .expect(200);

      expect(res.body.data.length).toBeLessThanOrEqual(2);
    });
  });
});
