import request from 'supertest';
import {
  LeagueStatus,
  MatchRoomStatus,
  MatchStatus,
  ResultStatus,
  SeasonPeriodStatus,
  SeasonStatus,
  SkillTier,
  StreamPlatform,
} from '@prisma/client';
import { createTestApp } from './test-helpers/app.factory';
import {
  cleanDatabase,
  createUsersWithSkillTier,
  seedCoreForLeaguesAndSeasons,
} from './test-helpers/db.helper';

describe('Scores (e2e)', () => {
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

  it('GET /leagues/scores/season returns grouped active-season matches for the selected day', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    expect(gameVersion).toBeTruthy();
    expect(division).toBeTruthy();

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 Q1',
        year: 2026,
        quarter: 1,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-03-31T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'Scores Public League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-01-05T00:00:00.000Z'),
        seasonEndDate: new Date('2026-03-15T00:00:00.000Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Public scores league',
        leagueSeasons: {
          create: {
            name: '2026 Q1 League Season',
            startDate: new Date('2026-01-05T00:00:00.000Z'),
            endDate: new Date('2026-03-15T00:00:00.000Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const excludedDraftLeague = await appInstance.prisma.league.create({
      data: {
        name: 'Scores Draft League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-01-05T00:00:00.000Z'),
        seasonEndDate: new Date('2026-03-15T00:00:00.000Z'),
        status: LeagueStatus.DRAFT,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Excluded draft league',
        leagueSeasons: {
          create: {
            name: '2026 Q1 Draft Season',
            startDate: new Date('2026-01-05T00:00:00.000Z'),
            endDate: new Date('2026-03-15T00:00:00.000Z'),
            status: SeasonStatus.UPCOMING,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2, player3, player4] = await createUsersWithSkillTier(
      appInstance.prisma,
      [
        {
          email: `e2e+scores-p1-${Date.now()}@example.com`,
          password: 'Password!123',
          displayName: 'Scores P1',
          skillTier: SkillTier.ELITE,
        },
        {
          email: `e2e+scores-p2-${Date.now()}@example.com`,
          password: 'Password!123',
          displayName: 'Scores P2',
          skillTier: SkillTier.ELITE,
        },
        {
          email: `e2e+scores-p3-${Date.now()}@example.com`,
          password: 'Password!123',
          displayName: 'Scores P3',
          skillTier: SkillTier.ELITE,
        },
        {
          email: `e2e+scores-p4-${Date.now()}@example.com`,
          password: 'Password!123',
          displayName: 'Scores P4',
          skillTier: SkillTier.ELITE,
        },
      ],
    );

    const selectedDate = '2026-02-14';
    const nextDate = '2026-02-15';
    const leagueSeason = league.leagueSeasons[0];
    const excludedLeagueSeason = excludedDraftLeague.leagueSeasons[0];

    const scheduledMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date(`${selectedDate}T13:00:00.000Z`),
        status: MatchStatus.SCHEDULED,
      },
    });

    const liveMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player3.id,
        player2Id: player4.id,
        scheduledDate: new Date(`${selectedDate}T14:00:00.000Z`),
        status: MatchStatus.IN_PROGRESS,
      },
    });

    const completedMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player3.id,
        scheduledDate: new Date(`${selectedDate}T15:00:00.000Z`),
        status: MatchStatus.COMPLETED,
      },
    });

    const completedResult = await appInstance.prisma.matchResult.create({
      data: {
        matchId: completedMatch.id,
        player1Score: 2,
        player2Score: 1,
        submittedBy: player1.id,
        confirmedBy: player3.id,
        status: ResultStatus.CONFIRMED,
      },
    });

    await appInstance.prisma.match.update({
      where: { id: completedMatch.id },
      data: { resultId: completedResult.id },
    });

    await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player2.id,
        player2Id: player4.id,
        scheduledDate: new Date(`${nextDate}T12:00:00.000Z`),
        status: MatchStatus.SCHEDULED,
      },
    });

    const excludedDraftMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: excludedDraftLeague.id,
        seasonId: excludedLeagueSeason.id,
        player1Id: player2.id,
        player2Id: player3.id,
        scheduledDate: new Date(`${selectedDate}T16:00:00.000Z`),
        status: MatchStatus.SCHEDULED,
      },
    });

    const res = await request(appInstance.app.getHttpServer())
      .get('/api/v1/leagues/scores/season')
      .query({ date: selectedDate })
      .expect(200);

    expect(res.body.status).toBe(true);
    expect(res.body.data.selectedDate).toBe(selectedDate);
    expect(res.body.data.season.id).toBe(activeSeason.id);
    expect(res.body.data.availableDates).toEqual([selectedDate, nextDate]);

    expect(res.body.data.groups).toHaveLength(1);
    const [group] = res.body.data.groups;

    expect(group.league.id).toBe(league.id);
    expect(group.league.name).toBe('Scores Public League');
    expect(group.counts).toEqual({
      scheduled: 1,
      live: 1,
      completed: 1,
    });

    expect(group.matches.map((match: { id: string }) => match.id)).toEqual([
      scheduledMatch.id,
      liveMatch.id,
      completedMatch.id,
    ]);
    expect(group.matches.some((match: { id: string }) => match.id === excludedDraftMatch.id)).toBe(false);
    expect(group.matches[2].result).toMatchObject({
      id: completedResult.id,
      player1Score: 2,
      player2Score: 1,
      status: ResultStatus.CONFIRMED,
    });
  });

  it('GET /leagues/scores/season omits scores for completed matches until result is confirmed', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 Q2',
        year: 2026,
        quarter: 2,
        startDate: new Date('2026-04-01T00:00:00.000Z'),
        endDate: new Date('2026-06-30T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'Scores Pending League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-04-05T00:00:00.000Z'),
        seasonEndDate: new Date('2026-06-15T23:59:59.999Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Pending scores',
        leagueSeasons: {
          create: {
            name: '2026 Q2 Season',
            startDate: new Date('2026-04-05T00:00:00.000Z'),
            endDate: new Date('2026-06-15T23:59:59.999Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+scores-pending-a-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Pending A',
        skillTier: SkillTier.ELITE,
      },
      {
        email: `e2e+scores-pending-b-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Pending B',
        skillTier: SkillTier.ELITE,
      },
    ]);

    const selectedDate = '2026-05-01';
    const leagueSeason = league.leagueSeasons[0];

    const pendingMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date(`${selectedDate}T15:00:00.000Z`),
        status: MatchStatus.COMPLETED,
      },
    });

    const pendingResult = await appInstance.prisma.matchResult.create({
      data: {
        matchId: pendingMatch.id,
        player1Score: 3,
        player2Score: 0,
        submittedBy: player1.id,
        status: ResultStatus.PENDING,
      },
    });

    await appInstance.prisma.match.update({
      where: { id: pendingMatch.id },
      data: { resultId: pendingResult.id },
    });

    const res = await request(appInstance.app.getHttpServer())
      .get('/api/v1/leagues/scores/season')
      .query({ date: selectedDate })
      .expect(200);

    const group = res.body.data.groups.find((g: { league: { id: string } }) => g.league.id === league.id);
    expect(group).toBeTruthy();
    const matchRow = group.matches.find((m: { id: string }) => m.id === pendingMatch.id);
    expect(matchRow).toBeTruthy();
    expect(matchRow.result).toBeNull();
  });

  it('GET /leagues/scores/season includes liveStream when featured probe is fresh and both players activated', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 Stream Scores',
        year: 2026,
        quarter: 7,
        startDate: new Date('2026-07-01T00:00:00.000Z'),
        endDate: new Date('2026-07-31T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'Stream Scores League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-07-01T00:00:00.000Z'),
        seasonEndDate: new Date('2026-07-31T23:59:59.999Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Stream scores',
        leagueSeasons: {
          create: {
            name: '2026 Q7',
            startDate: new Date('2026-07-01T00:00:00.000Z'),
            endDate: new Date('2026-07-31T23:59:59.999Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+stream-a-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Stream A',
        skillTier: SkillTier.ELITE,
      },
      {
        email: `e2e+stream-b-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Stream B',
        skillTier: SkillTier.ELITE,
      },
    ]);

    const selectedDate = '2026-07-15';
    const leagueSeason = league.leagueSeasons[0];
    const suffix = Date.now().toString(36);

    const liveMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date(`${selectedDate}T18:00:00.000Z`),
        status: MatchStatus.IN_PROGRESS,
      },
    });

    await appInstance.prisma.matchRoom.create({
      data: {
        matchId: liveMatch.id,
        roomCode: `ST${suffix.slice(-6)}`.toUpperCase(),
        verificationCode: `VF${suffix}`.slice(0, 12).toUpperCase(),
        status: MatchRoomStatus.WAITING,
        expiresAt: new Date(Date.now() + 86_400_000),
        player1StreamPlatform: StreamPlatform.TWITCH,
        player1StreamSubject: 'p1_login',
        player1StreamActivatedAt: new Date(),
        player2StreamPlatform: StreamPlatform.TWITCH,
        player2StreamSubject: 'p2_login',
        player2StreamActivatedAt: new Date(),
        streamFeaturedTwitchLogin: 'featured_broadcaster',
        streamFeaturedYoutubeVideoId: null,
        streamLastProbeAt: new Date(),
      },
    });

    const res = await request(appInstance.app.getHttpServer())
      .get('/api/v1/leagues/scores/season')
      .query({ date: selectedDate })
      .expect(200);

    const group = res.body.data.groups.find(
      (g: { league: { id: string } }) => g.league.id === league.id,
    );
    expect(group).toBeTruthy();
    const row = group.matches.find((m: { id: string }) => m.id === liveMatch.id);
    expect(row).toBeTruthy();
    expect(row.liveStream).toEqual({
      type: 'twitch',
      twitchChannel: 'featured_broadcaster',
      youtubeVideoId: null,
      youtubeChannelId: null,
    });
  });

  it('GET /leagues/scores/season includes liveStream when only one player activated and featured probe is fresh', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 One Stream',
        year: 2026,
        quarter: 9,
        startDate: new Date('2026-09-01T00:00:00.000Z'),
        endDate: new Date('2026-09-30T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'One Stream League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-09-01T00:00:00.000Z'),
        seasonEndDate: new Date('2026-09-30T23:59:59.999Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'One stream',
        leagueSeasons: {
          create: {
            name: '2026 Q9',
            startDate: new Date('2026-09-01T00:00:00.000Z'),
            endDate: new Date('2026-09-30T23:59:59.999Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+one-stream-a-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'One A',
        skillTier: SkillTier.ELITE,
      },
      {
        email: `e2e+one-stream-b-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'One B',
        skillTier: SkillTier.ELITE,
      },
    ]);

    const selectedDate = '2026-09-12';
    const leagueSeason = league.leagueSeasons[0];
    const suffix = Date.now().toString(36);

    const liveMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date(`${selectedDate}T19:00:00.000Z`),
        status: MatchStatus.IN_PROGRESS,
      },
    });

    await appInstance.prisma.matchRoom.create({
      data: {
        matchId: liveMatch.id,
        roomCode: `OS${suffix.slice(-6)}`.toUpperCase(),
        verificationCode: `VO${suffix}`.slice(0, 12).toUpperCase(),
        status: MatchRoomStatus.WAITING,
        expiresAt: new Date(Date.now() + 86_400_000),
        player1StreamPlatform: StreamPlatform.TWITCH,
        player1StreamSubject: 'solo_broadcaster',
        player1StreamActivatedAt: new Date(),
        streamFeaturedTwitchLogin: 'solo_broadcaster',
        streamFeaturedYoutubeVideoId: null,
        streamLastProbeAt: new Date(),
      },
    });

    const res = await request(appInstance.app.getHttpServer())
      .get('/api/v1/leagues/scores/season')
      .query({ date: selectedDate })
      .expect(200);

    const group = res.body.data.groups.find(
      (g: { league: { id: string } }) => g.league.id === league.id,
    );
    expect(group).toBeTruthy();
    const row = group.matches.find((m: { id: string }) => m.id === liveMatch.id);
    expect(row).toBeTruthy();
    expect(row.liveStream).toEqual({
      type: 'twitch',
      twitchChannel: 'solo_broadcaster',
      youtubeVideoId: null,
      youtubeChannelId: null,
    });
  });

  it('GET /leagues/scores/season falls back to persisted featured stream when streamLastProbeAt is stale', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 Stale Stream',
        year: 2026,
        quarter: 8,
        startDate: new Date('2026-08-01T00:00:00.000Z'),
        endDate: new Date('2026-08-31T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'Stale Stream League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-08-01T00:00:00.000Z'),
        seasonEndDate: new Date('2026-08-31T23:59:59.999Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Stale',
        leagueSeasons: {
          create: {
            name: '2026 Q8',
            startDate: new Date('2026-08-01T00:00:00.000Z'),
            endDate: new Date('2026-08-31T23:59:59.999Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+stale-a-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Stale A',
        skillTier: SkillTier.ELITE,
      },
      {
        email: `e2e+stale-b-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Stale B',
        skillTier: SkillTier.ELITE,
      },
    ]);

    const selectedDate = '2026-08-10';
    const leagueSeason = league.leagueSeasons[0];
    const suffix = Date.now().toString(36);

    const liveMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date(`${selectedDate}T18:00:00.000Z`),
        status: MatchStatus.ROOM_ACTIVE,
      },
    });

    await appInstance.prisma.matchRoom.create({
      data: {
        matchId: liveMatch.id,
        roomCode: `SL${suffix.slice(-6)}`.toUpperCase(),
        verificationCode: `VS${suffix}`.slice(0, 12).toUpperCase(),
        status: MatchRoomStatus.WAITING,
        expiresAt: new Date(Date.now() + 86_400_000),
        player1StreamPlatform: StreamPlatform.TWITCH,
        player1StreamSubject: 'p1',
        player1StreamActivatedAt: new Date(),
        player2StreamPlatform: StreamPlatform.TWITCH,
        player2StreamSubject: 'p2',
        player2StreamActivatedAt: new Date(),
        streamFeaturedTwitchLogin: 'old_channel',
        streamFeaturedYoutubeVideoId: null,
        streamLastProbeAt: new Date(Date.now() - 10 * 60 * 1000),
      },
    });

    const res = await request(appInstance.app.getHttpServer())
      .get('/api/v1/leagues/scores/season')
      .query({ date: selectedDate })
      .expect(200);

    const group = res.body.data.groups.find(
      (g: { league: { id: string } }) => g.league.id === league.id,
    );
    expect(group).toBeTruthy();
    const row = group.matches.find((m: { id: string }) => m.id === liveMatch.id);
    expect(row).toBeTruthy();
    expect(row.liveStream).toEqual({
      type: 'twitch',
      twitchChannel: 'old_channel',
      youtubeVideoId: null,
      youtubeChannelId: null,
    });
  });

  it('GET /leagues/scores/live/:matchId returns live context when stream is available', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 Spectator Live',
        year: 2026,
        quarter: 21,
        startDate: new Date('2026-12-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'Spectator Live League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-12-01T00:00:00.000Z'),
        seasonEndDate: new Date('2026-12-31T23:59:59.999Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Spectator live',
        leagueSeasons: {
          create: {
            name: '2026 Q12',
            startDate: new Date('2026-12-01T00:00:00.000Z'),
            endDate: new Date('2026-12-31T23:59:59.999Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+spec-live-a-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Spec A',
        skillTier: SkillTier.ELITE,
      },
      {
        email: `e2e+spec-live-b-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Spec B',
        skillTier: SkillTier.ELITE,
      },
    ]);

    const leagueSeason = league.leagueSeasons[0];
    const suffix = Date.now().toString(36);

    const liveMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date('2026-12-10T18:00:00.000Z'),
        status: MatchStatus.IN_PROGRESS,
      },
    });

    await appInstance.prisma.matchRoom.create({
      data: {
        matchId: liveMatch.id,
        roomCode: `SP${suffix.slice(-6)}`.toUpperCase(),
        verificationCode: `VP${suffix}`.slice(0, 12).toUpperCase(),
        status: MatchRoomStatus.WAITING,
        expiresAt: new Date(Date.now() + 86_400_000),
        player1StreamPlatform: StreamPlatform.TWITCH,
        player1StreamSubject: 'p1',
        player1StreamActivatedAt: new Date(),
        player2StreamPlatform: StreamPlatform.TWITCH,
        player2StreamSubject: 'p2',
        player2StreamActivatedAt: new Date(),
        streamFeaturedTwitchLogin: 'spec_channel',
        streamFeaturedYoutubeVideoId: null,
        streamLastProbeAt: new Date(),
      },
    });

    const res = await request(appInstance.app.getHttpServer())
      .get(`/api/v1/leagues/scores/live/${liveMatch.id}`)
      .expect(200);

    expect(res.body.data.matchId).toBe(liveMatch.id);
    expect(res.body.data.spectatorMode).toBe('live');
    expect(res.body.data.interactionsOpen).toBe(true);
    expect(res.body.data.liveStream).toEqual({
      type: 'twitch',
      twitchChannel: 'spec_channel',
      youtubeVideoId: null,
      twitchVideoId: null,
    });
    expect(res.body.data.player1.displayName).toBe('Spec A');
    expect(res.body.data.player2.displayName).toBe('Spec B');
  });

  it('GET /leagues/scores/live/:matchId returns 404 when match is not live with stream', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 Spectator 404',
        year: 2026,
        quarter: 22,
        startDate: new Date('2026-11-01T00:00:00.000Z'),
        endDate: new Date('2026-11-30T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'Spectator 404 League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-11-01T00:00:00.000Z'),
        seasonEndDate: new Date('2026-11-30T23:59:59.999Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Spectator 404',
        leagueSeasons: {
          create: {
            name: '2026 Q11',
            startDate: new Date('2026-11-01T00:00:00.000Z'),
            endDate: new Date('2026-11-30T23:59:59.999Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+spec-404-a-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Nope A',
        skillTier: SkillTier.ELITE,
      },
      {
        email: `e2e+spec-404-b-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Nope B',
        skillTier: SkillTier.ELITE,
      },
    ]);

    const leagueSeason = league.leagueSeasons[0];
    const scheduledMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date('2026-11-10T18:00:00.000Z'),
        status: MatchStatus.SCHEDULED,
      },
    });

    await request(appInstance.app.getHttpServer())
      .get(`/api/v1/leagues/scores/live/${scheduledMatch.id}`)
      .expect(404);
  });

  it('POST /leagues/scores/live/:matchId/poll/vote returns 409 on duplicate vote', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 Poll Dup',
        year: 2026,
        quarter: 23,
        startDate: new Date('2026-10-01T00:00:00.000Z'),
        endDate: new Date('2026-10-31T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'Poll Dup League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-10-01T00:00:00.000Z'),
        seasonEndDate: new Date('2026-10-31T23:59:59.999Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Poll dup',
        leagueSeasons: {
          create: {
            name: '2026 Q10',
            startDate: new Date('2026-10-01T00:00:00.000Z'),
            endDate: new Date('2026-10-31T23:59:59.999Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+poll-a-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Poll A',
        skillTier: SkillTier.ELITE,
      },
      {
        email: `e2e+poll-b-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Poll B',
        skillTier: SkillTier.ELITE,
      },
    ]);

    const leagueSeason = league.leagueSeasons[0];
    const suffix = Date.now().toString(36);
    const liveMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date('2026-10-15T18:00:00.000Z'),
        status: MatchStatus.IN_PROGRESS,
      },
    });

    await appInstance.prisma.matchRoom.create({
      data: {
        matchId: liveMatch.id,
        roomCode: `PL${suffix.slice(-6)}`.toUpperCase(),
        verificationCode: `PL${suffix}`.slice(0, 12).toUpperCase(),
        status: MatchRoomStatus.WAITING,
        expiresAt: new Date(Date.now() + 86_400_000),
        player1StreamPlatform: StreamPlatform.TWITCH,
        player1StreamSubject: 'p1',
        player1StreamActivatedAt: new Date(),
        player2StreamPlatform: StreamPlatform.TWITCH,
        player2StreamSubject: 'p2',
        player2StreamActivatedAt: new Date(),
        streamFeaturedTwitchLogin: 'poll_ch',
        streamFeaturedYoutubeVideoId: null,
        streamLastProbeAt: new Date(),
      },
    });

    const spectatorId = 'aaaaaaaa-bbbb-4ccc-baaa-aaaaaaaaaaaa';

    await request(appInstance.app.getHttpServer())
      .post(`/api/v1/leagues/scores/live/${liveMatch.id}/poll/vote`)
      .set('X-Spectator-Id', spectatorId)
      .send({ choice: 'PLAYER1' })
      .expect(200);

    await request(appInstance.app.getHttpServer())
      .post(`/api/v1/leagues/scores/live/${liveMatch.id}/poll/vote`)
      .set('X-Spectator-Id', spectatorId)
      .send({ choice: 'PLAYER2' })
      .expect(409);
  });

  it('POST /leagues/scores/live/:matchId/chat rejects disallowed emoji', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 Chat Emoji',
        year: 2026,
        quarter: 24,
        startDate: new Date('2026-05-01T00:00:00.000Z'),
        endDate: new Date('2026-05-31T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'Chat Emoji League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-05-01T00:00:00.000Z'),
        seasonEndDate: new Date('2026-05-31T23:59:59.999Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Chat emoji',
        leagueSeasons: {
          create: {
            name: '2026 Q5b',
            startDate: new Date('2026-05-01T00:00:00.000Z'),
            endDate: new Date('2026-05-31T23:59:59.999Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+chat-a-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Chat A',
        skillTier: SkillTier.ELITE,
      },
      {
        email: `e2e+chat-b-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Chat B',
        skillTier: SkillTier.ELITE,
      },
    ]);

    const leagueSeason = league.leagueSeasons[0];
    const suffix = Date.now().toString(36);
    const liveMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date('2026-05-15T18:00:00.000Z'),
        status: MatchStatus.IN_PROGRESS,
      },
    });

    await appInstance.prisma.matchRoom.create({
      data: {
        matchId: liveMatch.id,
        roomCode: `CH${suffix.slice(-6)}`.toUpperCase(),
        verificationCode: `CH${suffix}`.slice(0, 12).toUpperCase(),
        status: MatchRoomStatus.WAITING,
        expiresAt: new Date(Date.now() + 86_400_000),
        player1StreamPlatform: StreamPlatform.TWITCH,
        player1StreamSubject: 'p1',
        player1StreamActivatedAt: new Date(),
        player2StreamPlatform: StreamPlatform.TWITCH,
        player2StreamSubject: 'p2',
        player2StreamActivatedAt: new Date(),
        streamFeaturedTwitchLogin: 'chat_ch',
        streamFeaturedYoutubeVideoId: null,
        streamLastProbeAt: new Date(),
      },
    });

    const spectatorId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';

    await request(appInstance.app.getHttpServer())
      .post(`/api/v1/leagues/scores/live/${liveMatch.id}/chat`)
      .set('X-Spectator-Id', spectatorId)
      .send({ kind: 'EMOJI', emoji: '🧪' })
      .expect(400);
  });

  it('POST /leagues/scores/live/:matchId/chat returns 403 when match is in replay (interactions closed)', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 Chat Closed',
        year: 2026,
        quarter: 25,
        startDate: new Date('2026-06-01T00:00:00.000Z'),
        endDate: new Date('2026-06-30T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'Chat Closed League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-06-01T00:00:00.000Z'),
        seasonEndDate: new Date('2026-06-30T23:59:59.999Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Chat closed',
        leagueSeasons: {
          create: {
            name: '2026 Q6',
            startDate: new Date('2026-06-01T00:00:00.000Z'),
            endDate: new Date('2026-06-30T23:59:59.999Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+chat-closed-a-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Closed A',
        skillTier: SkillTier.ELITE,
      },
      {
        email: `e2e+chat-closed-b-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Closed B',
        skillTier: SkillTier.ELITE,
      },
    ]);

    const leagueSeason = league.leagueSeasons[0];
    const suffix = Date.now().toString(36);
    const endedMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date('2026-06-10T18:00:00.000Z'),
        status: MatchStatus.COMPLETED,
      },
    });

    await appInstance.prisma.matchRoom.create({
      data: {
        matchId: endedMatch.id,
        roomCode: `CC${suffix.slice(-6)}`.toUpperCase(),
        verificationCode: `CC${suffix}`.slice(0, 12).toUpperCase(),
        status: MatchRoomStatus.COMPLETED,
        expiresAt: new Date(Date.now() + 86_400_000),
        matchEndedAt: new Date(),
        player1StreamPlatform: StreamPlatform.TWITCH,
        player1StreamSubject: 'p1',
        player1StreamActivatedAt: new Date(),
        player2StreamPlatform: StreamPlatform.TWITCH,
        player2StreamSubject: 'p2',
        player2StreamActivatedAt: new Date(),
        streamFeaturedTwitchLogin: 'still_on_disk',
        streamFeaturedYoutubeVideoId: null,
        streamLastProbeAt: new Date(),
      },
    });

    const spectatorId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

    const liveCtx = await request(appInstance.app.getHttpServer())
      .get(`/api/v1/leagues/scores/live/${endedMatch.id}`)
      .expect(200);
    expect(liveCtx.body.data.spectatorMode).toBe('replay');
    expect(liveCtx.body.data.interactionsOpen).toBe(false);

    await request(appInstance.app.getHttpServer())
      .post(`/api/v1/leagues/scores/live/${endedMatch.id}/chat`)
      .set('X-Spectator-Id', spectatorId)
      .send({ kind: 'TEXT', text: 'late' })
      .expect(403);
  });

  it('GET /leagues/scores/live/:matchId returns replay context when ended with featured YouTube id', async () => {
    const gameVersion = await appInstance.prisma.gameVersion.findUnique({
      where: { code: 'FC25' },
    });
    const division = await appInstance.prisma.division.findUnique({
      where: { name: 'Conference' },
    });

    const activeSeason = await appInstance.prisma.season.create({
      data: {
        name: '2026 Replay Ctx',
        year: 2026,
        quarter: 26,
        startDate: new Date('2026-07-01T00:00:00.000Z'),
        endDate: new Date('2026-07-31T23:59:59.999Z'),
        status: SeasonPeriodStatus.ACTIVE,
      },
    });

    const league = await appInstance.prisma.league.create({
      data: {
        name: 'Replay Ctx League',
        divisionId: division!.id,
        seasonId: activeSeason.id,
        tiers: [SkillTier.ELITE],
        gameVersion: gameVersion!.code,
        seasonStartDate: new Date('2026-07-01T00:00:00.000Z'),
        seasonEndDate: new Date('2026-07-31T23:59:59.999Z'),
        status: LeagueStatus.IN_PROGRESS,
        maxPlayers: 20,
        entryFeeCoinsAtCreation: 0,
        grandPrizeCoinsAtCreation: 0,
        description: 'Replay ctx',
        leagueSeasons: {
          create: {
            name: '2026 Q7',
            startDate: new Date('2026-07-01T00:00:00.000Z'),
            endDate: new Date('2026-07-31T23:59:59.999Z'),
            status: SeasonStatus.IN_PROGRESS,
          },
        },
      } as any,
      include: { leagueSeasons: true },
    });

    const [player1, player2] = await createUsersWithSkillTier(appInstance.prisma, [
      {
        email: `e2e+replay-ctx-a-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Replay A',
        skillTier: SkillTier.ELITE,
      },
      {
        email: `e2e+replay-ctx-b-${Date.now()}@example.com`,
        password: 'Password!123',
        displayName: 'Replay B',
        skillTier: SkillTier.ELITE,
      },
    ]);

    const leagueSeason = league.leagueSeasons[0];
    const suffix = Date.now().toString(36);
    const replayMatch = await appInstance.prisma.match.create({
      data: {
        leagueId: league.id,
        seasonId: leagueSeason.id,
        player1Id: player1.id,
        player2Id: player2.id,
        scheduledDate: new Date('2026-07-10T18:00:00.000Z'),
        status: MatchStatus.COMPLETED,
      },
    });

    await appInstance.prisma.matchRoom.create({
      data: {
        matchId: replayMatch.id,
        roomCode: `RP${suffix.slice(-6)}`.toUpperCase(),
        verificationCode: `RP${suffix}`.slice(0, 12).toUpperCase(),
        status: MatchRoomStatus.COMPLETED,
        expiresAt: new Date(Date.now() + 86_400_000),
        matchEndedAt: new Date(),
        livePlayer1Score: 2,
        livePlayer2Score: 1,
        player1StreamPlatform: StreamPlatform.YOUTUBE,
        player1StreamSubject: 'chan',
        player1StreamActivatedAt: new Date(),
        player2StreamPlatform: StreamPlatform.YOUTUBE,
        player2StreamSubject: 'chan2',
        player2StreamActivatedAt: new Date(),
        streamFeaturedTwitchLogin: null,
        streamFeaturedYoutubeVideoId: 'dQw4w9WgXcQ',
        streamLastProbeAt: new Date(),
      },
    });

    const getRes = await request(appInstance.app.getHttpServer())
      .get(`/api/v1/leagues/scores/live/${replayMatch.id}`)
      .expect(200);

    expect(getRes.body.data.spectatorMode).toBe('replay');
    expect(getRes.body.data.interactionsOpen).toBe(false);
    expect(getRes.body.data.liveStream.type).toBe('youtube');
    expect(getRes.body.data.liveStream.youtubeVideoId).toBe('dQw4w9WgXcQ');

    const pollRes = await request(appInstance.app.getHttpServer())
      .get(`/api/v1/leagues/scores/live/${replayMatch.id}/poll`)
      .expect(200);
    expect(pollRes.body.data).toMatchObject({
      votesPlayer1: 0,
      votesPlayer2: 0,
      totalVotes: 0,
    });

    const spectatorId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    await request(appInstance.app.getHttpServer())
      .post(`/api/v1/leagues/scores/live/${replayMatch.id}/chat`)
      .set('X-Spectator-Id', spectatorId)
      .send({ kind: 'TEXT', text: 'nope' })
      .expect(403);

    await request(appInstance.app.getHttpServer())
      .post(`/api/v1/leagues/scores/live/${replayMatch.id}/spectator`)
      .expect(403);
  });
});
