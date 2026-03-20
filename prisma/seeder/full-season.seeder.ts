import {
  PrismaClient,
  SkillTier,
  LeagueStatus,
  SeasonStatus,
  SeasonPeriodStatus,
  MatchStatus,
  ResultStatus,
  TierType,
} from '@prisma/client';
import * as bcrypt from 'bcrypt';

const SKILL_TIERS: SkillTier[] = ['ELITE', 'ADVANCED', 'INTERMEDIATE', 'BEGINNER'];
const GAME_VERSIONS = [
  { code: 'FC25', name: 'FC 25', order: 0 },
  { code: 'FC26', name: 'FC 26', order: 1 },
];
const DIVISIONS = [
  { name: 'Premier', order: 1, tierType: 'PREMIER' as TierType },
  { name: 'Conference', order: 2, tierType: 'CONFERENCE' as TierType },
  { name: 'Regional', order: 3, tierType: 'REGIONAL' as TierType },
  { name: 'Academy', order: 4, tierType: 'ACADEMY' as TierType },
];

/** Display names for seeded users (need at least 16 for ELITE × 4 divisions, plus others) */
export const FULL_SEASON_DISPLAY_NAMES = [
  'AlexM', 'JordanS', 'TaylorJ', 'MorganW', 'CaseyB', 'RileyD', 'QuinnM', 'SageW',
  'BlakeM', 'CameronT', 'DakotaA', 'EmeryT', 'FinleyJ', 'HarperW', 'HaydenH', 'JamieM',
  'KendallT', 'LoganG', 'ParkerM', 'ReeseR', 'SkylerB', 'RiverK', 'PhoenixL', 'DrewM',
  'AveryN', 'JordanP', 'SamQ', 'CharlieR', 'MaxS', 'RobinT', 'CaseyU', 'DakotaV',
  'EllisW', 'FrankieX', 'GrayY', 'HarperZ', 'IndigoA', 'JesseB', 'KaiC', 'MorganD',
  'NicoE', 'OakleyF', 'PeytonG', 'QuinnH', 'RowanI', 'SageJ', 'TatumK', 'WinterL',
];

function generateScore(): { p1: number; p2: number } {
  const p1 = Math.floor(Math.random() * 5) + 0;
  const p2 = Math.floor(Math.random() * 5) + 0;
  if (p1 === p2) {
    return Math.random() < 0.5 ? { p1: p1 + 1, p2 } : { p1, p2: p2 + 1 };
  }
  return { p1, p2 };
}

export async function seedFullSeason(prisma: PrismaClient) {
  console.log('🌱 Full season seeder: game versions, divisions, season, leagues, users, fixtures, stats...\n');

  // 1) Game versions
  for (const gv of GAME_VERSIONS) {
    await prisma.gameVersion.upsert({
      where: { code: gv.code },
      update: {},
      create: { code: gv.code, name: gv.name, order: gv.order, isActive: true },
    });
  }
  console.log('✅ Game versions: FC25, FC26');

  // 2) Divisions
  for (const div of DIVISIONS) {
    await prisma.division.upsert({
      where: { name: div.name },
      update: {},
      create: {
        name: div.name,
        description: `${div.name} division`,
        order: div.order,
      },
    });
  }
  console.log('✅ Divisions: Premier, Conference, Regional, Academy');

  const divisions = await prisma.division.findMany({ orderBy: { order: 'asc' } });
  const gameVersionCodes = GAME_VERSIONS.map((g) => g.code);

  // 3) Season with tiers
  const year = new Date().getFullYear();
  const quarter = 1;
  const startDate = new Date(year, 0, 1);
  const endDate = new Date(year, 5, 30); // end of Q2
  const seasonName = `${year} Q${quarter}`;

  let season = await prisma.season.findUnique({
    where: { year_quarter: { year, quarter } },
    include: { tiers: true },
  });

  if (!season) {
    season = await prisma.season.create({
      data: {
        name: seasonName,
        year,
        quarter,
        startDate,
        endDate,
        status: SeasonPeriodStatus.DRAFT,
        tiers: {
          create: SKILL_TIERS.map((tier) => ({
            tier,
            entryFeeCents: 0,
            grandPrizeCents: 0,
            currency: 'USD',
          })),
        },
      },
      include: { tiers: true },
    });
    console.log(`✅ Season: ${seasonName}`);
  } else {
    console.log(`ℹ️  Season ${seasonName} already exists`);
  }

  // 4) Leagues (per tier × division × game version) and LeagueSeasons
  const leaguesByKey = new Map<string, { id: string; leagueSeasonId: string; tier: SkillTier; divisionName: string; gameVersion: string }>();
  const existingLeagues = await prisma.league.findMany({
    where: { seasonId: season.id },
    include: { leagueSeasons: { take: 1 } },
  });
  for (const l of existingLeagues) {
    const ls = l.leagueSeasons[0];
    if (ls) {
      leaguesByKey.set(`${l.seasonTierId}-${l.divisionId}-${l.gameVersion}`, {
        id: l.id,
        leagueSeasonId: ls.id,
        tier: (l.tiers as SkillTier[])[0],
        divisionName: divisions.find((d) => d.id === l.divisionId)?.name ?? '',
        gameVersion: l.gameVersion,
      });
    }
  }

  if (leaguesByKey.size === 0) {
    for (const tier of season.tiers) {
      for (const div of divisions) {
        for (const gv of gameVersionCodes) {
          const name = `${seasonName} - ${div.name} (${gv})`;
          const tierType = DIVISIONS.find((d) => d.name === div.name)?.tierType ?? null;
          const league = await prisma.league.create({
            data: {
              name,
              divisionId: div.id,
              seasonTierId: tier.id,
              seasonId: season.id,
              tiers: [tier.tier],
              ...(tierType && { tierType }),
              gameVersion: gv,
              seasonStartDate: startDate,
              seasonEndDate: endDate,
              status: LeagueStatus.IN_PROGRESS,
              maxPlayers: 20,
              entryFeeCentsAtCreation: 0,
              grandPrizeCentsAtCreation: 0,
              leagueSeasons: {
                create: {
                  name: seasonName,
                  startDate,
                  endDate,
                  status: SeasonStatus.IN_PROGRESS,
                },
              },
            } as any,
            include: { leagueSeasons: true },
          });
          const ls = league.leagueSeasons[0];
          if (ls) {
            leaguesByKey.set(`${tier.id}-${div.id}-${gv}`, {
              id: league.id,
              leagueSeasonId: ls.id,
              tier: tier.tier,
              divisionName: div.name,
              gameVersion: gv,
            });
          }
        }
      }
    }
    console.log(`✅ Leagues: ${leaguesByKey.size} (${SKILL_TIERS.length} tiers × ${divisions.length} divisions × ${gameVersionCodes.length} game versions)`);
  } else {
    console.log(`ℹ️  Leagues already exist for this season: ${leaguesByKey.size}`);
  }

  // 5) Users (with profile)
  const passwordHash = await bcrypt.hash('Password123!', 12);
  const userIds: string[] = [];
  for (let i = 0; i < FULL_SEASON_DISPLAY_NAMES.length; i++) {
    const displayName = FULL_SEASON_DISPLAY_NAMES[i];
    const email = `seed.${displayName.toLowerCase()}@example.com`;
    const existing = await prisma.user.findFirst({
      where: { profile: { displayName } },
      select: { id: true },
    });
    if (existing) {
      userIds.push(existing.id);
      continue;
    }
    const user = await prisma.user.create({
      data: {
        email,
        password: passwordHash,
        firstName: displayName.slice(0, 4),
        lastName: `Seed${i}`,
        emailVerified: true,
        profile: { create: { displayName } },
      },
      select: { id: true },
    });
    userIds.push(user.id);
  }
  console.log(`✅ Users: ${userIds.length}`);

  // 6) Registrations: assign users to leagues so each league has at least 5–6 players (ELITE needs 6 for CL)
  const leagueEntries = Array.from(leaguesByKey.entries());
  const playersPerLeague = 10;
  let regCount = 0;
  for (let lIdx = 0; lIdx < leagueEntries.length; lIdx++) {
    const [key, meta] = leagueEntries[lIdx];
    const start = (lIdx * playersPerLeague) % userIds.length;
    const ids = Array.from({ length: playersPerLeague }, (_, i) => userIds[(start + i) % userIds.length]);
    for (const uid of ids) {
      await prisma.leagueRegistration.upsert({
        where: {
          leagueId_userId: { leagueId: meta.id, userId: uid },
        },
        update: {},
        create: {
          leagueId: meta.id,
          userId: uid,
          status: 'APPROVED',
          approvedAt: new Date(),
        },
      });
      regCount++;
    }
  }
  console.log(`✅ Registrations: ${regCount}`);

  // 7) Matches, results, stats, match history (per league)
  let matchCount = 0;
  let resultCount = 0;
  for (const [, meta] of leaguesByKey) {
    const regs = await prisma.leagueRegistration.findMany({
      where: { leagueId: meta.id, status: 'APPROVED' },
      select: { userId: true },
    });
    const playerIds = regs.map((r) => r.userId);
    if (playerIds.length < 2) continue;

    const leagueSeason = await prisma.leagueSeason.findFirst({
      where: { leagueId: meta.id },
      orderBy: { startDate: 'desc' },
    });
    if (!leagueSeason) continue;

    const statsMap = new Map<string, { matchesPlayed: number; wins: number; draws: number; losses: number; goalsFor: number; goalsAgainst: number; points: number }>();
    playerIds.forEach((id) => {
      statsMap.set(id, { matchesPlayed: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0, points: 0 });
    });

    let matchDate = new Date(startDate);
    matchDate.setDate(matchDate.getDate() + 7);

    for (let i = 0; i < playerIds.length; i++) {
      for (let j = i + 1; j < playerIds.length; j++) {
        const p1Id = playerIds[i];
        const p2Id = playerIds[j];
        const { p1: p1Score, p2: p2Score } = generateScore();

        const match = await prisma.match.create({
          data: {
            leagueId: meta.id,
            seasonId: leagueSeason.id,
            player1Id: p1Id,
            player2Id: p2Id,
            scheduledDate: matchDate,
            status: MatchStatus.COMPLETED,
          },
        });

        const result = await prisma.matchResult.create({
          data: {
            matchId: match.id,
            player1Score: p1Score,
            player2Score: p2Score,
            submittedBy: p1Id,
            confirmedBy: p2Id,
            status: ResultStatus.CONFIRMED,
            submittedAt: matchDate,
            confirmedAt: new Date(matchDate.getTime() + 3600000),
            statisticsProcessedAt: new Date(matchDate.getTime() + 3600000),
          },
        });

        await prisma.match.update({
          where: { id: match.id },
          data: { resultId: result.id },
        });

        const s1 = statsMap.get(p1Id)!;
        const s2 = statsMap.get(p2Id)!;
        s1.matchesPlayed++;
        s2.matchesPlayed++;
        s1.goalsFor += p1Score;
        s1.goalsAgainst += p2Score;
        s2.goalsFor += p2Score;
        s2.goalsAgainst += p1Score;
        if (p1Score > p2Score) {
          s1.wins++;
          s1.points += 3;
          s2.losses++;
        } else if (p2Score > p1Score) {
          s2.wins++;
          s2.points += 3;
          s1.losses++;
        } else {
          s1.draws++;
          s2.draws++;
          s1.points++;
          s2.points++;
        }

        const p1Result = p1Score > p2Score ? 'win' : p2Score > p1Score ? 'loss' : 'draw';
        const p2Result = p2Score > p1Score ? 'win' : p1Score > p2Score ? 'loss' : 'draw';
        await prisma.matchHistory.createMany({
          data: [
            { userId: p1Id, matchId: match.id, opponentId: p2Id, result: p1Result, score: `${p1Score}-${p2Score}`, date: matchDate },
            { userId: p2Id, matchId: match.id, opponentId: p1Id, result: p2Result, score: `${p2Score}-${p1Score}`, date: matchDate },
          ],
        });

        matchCount++;
        resultCount++;
        matchDate = new Date(matchDate.getTime() + 24 * 60 * 60 * 1000);
      }
    }

    for (const [uid, s] of statsMap) {
      await prisma.playerStatistics.upsert({
        where: {
          userId_leagueId_seasonId: {
            userId: uid,
            leagueId: meta.id,
            seasonId: leagueSeason.id,
          },
        },
        update: s,
        create: {
          userId: uid,
          leagueId: meta.id,
          seasonId: leagueSeason.id,
          ...s,
        },
      });
    }
  }

  console.log(`✅ Matches: ${matchCount}, Results: ${resultCount}`);
  console.log(`✅ Player statistics and match history updated for all leagues.\n`);
  console.log('🎉 Full season seed complete. You can now commence a Champions League from this season (ELITE has 10 players per division).');
}
