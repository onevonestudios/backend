"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.FULL_SEASON_DISPLAY_NAMES = void 0;
exports.seedFullSeason = seedFullSeason;
const client_1 = require("@prisma/client");
const bcrypt = __importStar(require("bcrypt"));
const crypto_1 = require("crypto");
const game_versions_seeder_1 = require("./game-versions.seeder");
const SEED_ACHIEVEMENT_CODES = {
    WIN_STREAK_5: 'WIN_STREAK_5',
    GOALS_50: 'GOALS_50',
    PROMOTION_ACHIEVED: 'PROMOTION_ACHIEVED',
    CLEAN_SHEETS_10: 'CLEAN_SHEETS_10',
};
const SKILL_TIERS = ['ELITE', 'ADVANCED', 'INTERMEDIATE', 'BEGINNER'];
const TIER_PRICING = {
    ELITE: { entryFeeCents: 12_000, grandPrizeCents: 250_000 },
    ADVANCED: { entryFeeCents: 6_000, grandPrizeCents: 120_000 },
    INTERMEDIATE: { entryFeeCents: 2_500, grandPrizeCents: 50_000 },
    BEGINNER: { entryFeeCents: 0, grandPrizeCents: 0 },
};
const PROFILE_TIMEZONES = [
    'UTC',
    'Europe/London',
    'America/New_York',
    'America/Chicago',
    'America/Los_Angeles',
];
const PROFILE_PLATFORMS = ['PS5', 'XBOX', 'PC'];
const DIVISIONS = [
    { name: 'Premier', order: 1, tierType: 'PREMIER' },
    { name: 'Conference', order: 2, tierType: 'CONFERENCE' },
    { name: 'Regional', order: 3, tierType: 'REGIONAL' },
    { name: 'Academy', order: 4, tierType: 'ACADEMY' },
];
exports.FULL_SEASON_DISPLAY_NAMES = [
    'AlexM', 'JordanS', 'TaylorJ', 'MorganW', 'CaseyB', 'RileyD', 'QuinnM', 'SageW',
    'BlakeM', 'CameronT', 'DakotaA', 'EmeryT', 'FinleyJ', 'HarperW', 'HaydenH', 'JamieM',
    'KendallT', 'LoganG', 'ParkerM', 'ReeseR', 'SkylerB', 'RiverK', 'PhoenixL', 'DrewM',
    'AveryN', 'JordanP', 'SamQ', 'CharlieR', 'MaxS', 'RobinT', 'CaseyU', 'DakotaV',
    'EllisW', 'FrankieX', 'GrayY', 'HarperZ', 'IndigoA', 'JesseB', 'KaiC', 'MorganD',
    'NicoE', 'OakleyF', 'PeytonG', 'QuinnH', 'RowanI', 'SageJ', 'TatumK', 'WinterL',
];
function generateScore() {
    const p1 = Math.floor(Math.random() * 5) + 0;
    const p2 = Math.floor(Math.random() * 5) + 0;
    if (p1 === p2) {
        return Math.random() < 0.5 ? { p1: p1 + 1, p2 } : { p1, p2: p2 + 1 };
    }
    return { p1, p2 };
}
function getSeedAvatarUrl(displayName) {
    void displayName;
    return null;
}
function getSeedBio(displayName, preferredGameVersion) {
    return `${displayName} is a seeded competitor on oneVone playing ${preferredGameVersion} with a focus on league play and seasonal progression.`;
}
function getAchievementProfileBio(displayName, achievementCodes) {
    const labels = achievementCodes.map((code) => {
        switch (code) {
            case 'WIN_STREAK_5':
                return 'a 5-match win streak';
            case 'GOALS_50':
                return '50+ goals scored';
            case 'PROMOTION_ACHIEVED':
                return 'promotion achieved';
            case 'CLEAN_SHEETS_10':
                return '10+ clean sheets';
            default:
                return code;
        }
    });
    return `${displayName} has earned ${labels.join(', ')} during the seeded full season campaign.`;
}
async function seedFullSeason(prisma) {
    console.log('🌱 Full season seeder: game versions, divisions, season, leagues, users, fixtures, stats...\n');
    await (0, game_versions_seeder_1.seedGameVersions)(prisma);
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
    const gameVersionCodes = game_versions_seeder_1.GAME_VERSIONS.map((g) => g.code);
    const year = new Date().getFullYear();
    const quarter = 1;
    const startDate = new Date(year, 0, 1);
    const endDate = new Date(year, 5, 30);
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
                status: client_1.SeasonPeriodStatus.DRAFT,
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
    }
    else {
        console.log(`ℹ️  Season ${seasonName} already exists`);
    }
    for (const tier of season.tiers) {
        const pricing = TIER_PRICING[tier.tier];
        await prisma.seasonTier.update({
            where: { id: tier.id },
            data: {
                entryFeeCents: pricing.entryFeeCents,
                grandPrizeCents: pricing.grandPrizeCents,
                currency: 'USD',
            },
        });
    }
    season = await prisma.season.findUnique({
        where: { id: season.id },
        include: { tiers: true },
    });
    if (!season) {
        throw new Error(`Season ${seasonName} could not be reloaded after pricing sync`);
    }
    const leaguesByKey = new Map();
    const existingLeagues = await prisma.league.findMany({
        where: { seasonId: season.id },
        include: { leagueSeasons: { take: 1 } },
    });
    for (const l of existingLeagues) {
        const ls = l.leagueSeasons[0];
        const leagueTier = l.tiers[0];
        if (ls && leagueTier) {
            leaguesByKey.set(`${l.seasonTierId}-${l.divisionId}-${l.gameVersion}`, {
                id: l.id,
                leagueSeasonId: ls.id,
                tier: leagueTier,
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
                    const pricing = TIER_PRICING[tier.tier];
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
                            status: client_1.LeagueStatus.IN_PROGRESS,
                            maxPlayers: 20,
                            entryFeeCentsAtCreation: pricing.entryFeeCents,
                            grandPrizeCentsAtCreation: pricing.grandPrizeCents,
                            leagueSeasons: {
                                create: {
                                    name: seasonName,
                                    startDate,
                                    endDate,
                                    status: client_1.SeasonStatus.IN_PROGRESS,
                                },
                            },
                        },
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
    }
    else {
        console.log(`ℹ️  Leagues already exist for this season: ${leaguesByKey.size}`);
    }
    for (const tier of season.tiers) {
        const pricing = TIER_PRICING[tier.tier];
        await prisma.league.updateMany({
            where: {
                seasonId: season.id,
                seasonTierId: tier.id,
            },
            data: {
                entryFeeCentsAtCreation: pricing.entryFeeCents,
                grandPrizeCentsAtCreation: pricing.grandPrizeCents,
            },
        });
    }
    const passwordHash = await bcrypt.hash('Password123!', 12);
    const userIds = [];
    for (let i = 0; i < exports.FULL_SEASON_DISPLAY_NAMES.length; i++) {
        const displayName = exports.FULL_SEASON_DISPLAY_NAMES[i];
        const email = `seed.${displayName.toLowerCase()}@example.com`;
        const preferredGameVersion = gameVersionCodes[i % gameVersionCodes.length];
        const timezone = PROFILE_TIMEZONES[i % PROFILE_TIMEZONES.length];
        const platform = PROFILE_PLATFORMS[i % PROFILE_PLATFORMS.length];
        const platformId = `${displayName.toLowerCase()}_${preferredGameVersion.toLowerCase()}`;
        const existing = await prisma.user.findFirst({
            where: { profile: { displayName } },
            select: { id: true },
        });
        if (existing) {
            await prisma.profile.upsert({
                where: { userId: existing.id },
                update: {
                    displayName,
                    avatarUrl: getSeedAvatarUrl(displayName),
                    bio: getSeedBio(displayName, preferredGameVersion),
                    preferredGameVersion,
                    timezone,
                },
                create: {
                    userId: existing.id,
                    displayName,
                    avatarUrl: getSeedAvatarUrl(displayName),
                    bio: getSeedBio(displayName, preferredGameVersion),
                    preferredGameVersion,
                    timezone,
                },
            });
            await prisma.gamingPlatformLink.upsert({
                where: {
                    userId_platform_gameVersion: {
                        userId: existing.id,
                        platform,
                        gameVersion: preferredGameVersion,
                    },
                },
                update: {
                    platformId,
                    verified: true,
                },
                create: {
                    userId: existing.id,
                    platform,
                    platformId,
                    gameVersion: preferredGameVersion,
                    verified: true,
                },
            });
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
                profile: {
                    create: {
                        displayName,
                        avatarUrl: getSeedAvatarUrl(displayName),
                        bio: getSeedBio(displayName, preferredGameVersion),
                        preferredGameVersion,
                        timezone,
                    },
                },
                gamingPlatformLinks: {
                    create: {
                        platform,
                        platformId,
                        gameVersion: preferredGameVersion,
                        verified: true,
                    },
                },
            },
            select: { id: true },
        });
        userIds.push(user.id);
    }
    console.log(`✅ Users: ${userIds.length}`);
    const leagueEntries = Array.from(leaguesByKey.entries());
    const playersPerLeague = 10;
    let regCount = 0;
    let paymentCount = 0;
    let walletTxCount = 0;
    for (let lIdx = 0; lIdx < leagueEntries.length; lIdx++) {
        const [, meta] = leagueEntries[lIdx];
        const start = (lIdx * playersPerLeague) % userIds.length;
        const ids = Array.from({ length: playersPerLeague }, (_, i) => userIds[(start + i) % userIds.length]);
        const entryFeeCents = (await prisma.league.findUnique({
            where: { id: meta.id },
            select: { entryFeeCentsAtCreation: true },
        }))?.entryFeeCentsAtCreation ?? 0;
        for (const uid of ids) {
            const { regCreated, payCreated, wtCreated } = await seedRegistrationPaymentWallet(prisma, meta.id, uid, entryFeeCents);
            if (regCreated) {
                regCount++;
            }
            if (payCreated) {
                paymentCount++;
            }
            walletTxCount += wtCreated;
        }
    }
    console.log(`✅ Registrations: ${regCount}`);
    console.log(`✅ Payments: ${paymentCount}, Wallet transactions: ${walletTxCount}`);
    let matchCount = 0;
    let resultCount = 0;
    for (const [, meta] of leaguesByKey) {
        const regs = await prisma.leagueRegistration.findMany({
            where: { leagueId: meta.id, status: 'APPROVED' },
            select: { userId: true },
        });
        const playerIds = regs.map((r) => r.userId);
        if (playerIds.length < 2)
            continue;
        const leagueSeason = await prisma.leagueSeason.findFirst({
            where: { leagueId: meta.id },
            orderBy: { startDate: 'desc' },
        });
        if (!leagueSeason)
            continue;
        const statsMap = new Map();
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
                        status: client_1.MatchStatus.COMPLETED,
                    },
                });
                const result = await prisma.matchResult.create({
                    data: {
                        matchId: match.id,
                        player1Score: p1Score,
                        player2Score: p2Score,
                        submittedBy: p1Id,
                        confirmedBy: p2Id,
                        status: client_1.ResultStatus.CONFIRMED,
                        submittedAt: matchDate,
                        confirmedAt: new Date(matchDate.getTime() + 3600000),
                        statisticsProcessedAt: new Date(matchDate.getTime() + 3600000),
                    },
                });
                await prisma.match.update({
                    where: { id: match.id },
                    data: { resultId: result.id },
                });
                const s1 = statsMap.get(p1Id);
                const s2 = statsMap.get(p2Id);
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
                }
                else if (p2Score > p1Score) {
                    s2.wins++;
                    s2.points += 3;
                    s1.losses++;
                }
                else {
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
    const seededUsers = await prisma.user.findMany({
        where: {
            id: { in: userIds },
        },
        include: {
            profile: true,
            matchHistory: {
                orderBy: { date: 'desc' },
            },
            playerStatistics: true,
        },
    });
    const promotionUserIds = new Set();
    for (const [, meta] of leaguesByKey) {
        const leagueSeason = await prisma.leagueSeason.findUnique({
            where: { id: meta.leagueSeasonId },
            include: {
                playerStatistics: {
                    orderBy: [
                        { points: 'desc' },
                        { goalsFor: 'desc' },
                        { goalsAgainst: 'asc' },
                    ],
                },
            },
        });
        if (!leagueSeason) {
            continue;
        }
        for (const stat of leagueSeason.playerStatistics.slice(0, 3)) {
            promotionUserIds.add(stat.userId);
            const existingPromotion = await prisma.promotionHistory.findFirst({
                where: {
                    userId: stat.userId,
                    seasonId: leagueSeason.id,
                    type: client_1.PromotionType.PROMOTION,
                },
            });
            if (!existingPromotion) {
                await prisma.promotionHistory.create({
                    data: {
                        userId: stat.userId,
                        fromLeagueId: meta.id,
                        toLeagueId: meta.id,
                        seasonId: leagueSeason.id,
                        type: client_1.PromotionType.PROMOTION,
                    },
                });
            }
        }
    }
    let achievementCount = 0;
    for (const user of seededUsers) {
        const unlockedCodes = new Set();
        let winStreak = 0;
        for (const entry of user.matchHistory) {
            if (entry.result === 'win') {
                winStreak += 1;
            }
            else {
                break;
            }
        }
        if (winStreak >= 5) {
            unlockedCodes.add(SEED_ACHIEVEMENT_CODES.WIN_STREAK_5);
        }
        const totalGoals = user.playerStatistics.reduce((sum, stat) => sum + stat.goalsFor, 0);
        if (totalGoals >= 50) {
            unlockedCodes.add(SEED_ACHIEVEMENT_CODES.GOALS_50);
        }
        const cleanSheets = user.matchHistory.reduce((sum, entry) => {
            const [, goalsAgainstRaw] = entry.score.split('-');
            const goalsAgainst = parseInt(goalsAgainstRaw ?? '0', 10) || 0;
            return sum + (goalsAgainst === 0 ? 1 : 0);
        }, 0);
        if (cleanSheets >= 10) {
            unlockedCodes.add(SEED_ACHIEVEMENT_CODES.CLEAN_SHEETS_10);
        }
        if (promotionUserIds.has(user.id)) {
            unlockedCodes.add(SEED_ACHIEVEMENT_CODES.PROMOTION_ACHIEVED);
        }
        const codes = Array.from(unlockedCodes);
        if (codes.length === 0) {
            continue;
        }
        for (const code of codes) {
            await prisma.$executeRawUnsafe(`
          INSERT INTO "user_achievements" ("id", "userId", "code", "unlockedAt", "createdAt", "updatedAt")
          VALUES ($1, $2, $3::"AchievementCode", NOW(), NOW(), NOW())
          ON CONFLICT ("userId", "code") DO NOTHING
        `, (0, crypto_1.randomUUID)(), user.id, code);
        }
        await prisma.profile.update({
            where: { userId: user.id },
            data: {
                bio: getAchievementProfileBio(user.profile?.displayName ?? 'Seeded player', codes),
            },
        });
        achievementCount += codes.length;
    }
    console.log(`✅ User achievements persisted: ${achievementCount}`);
    console.log('🎉 Full season seed complete. You can now commence a Champions League from this season (ELITE has 10 players per division).');
}
async function seedRegistrationPaymentWallet(prisma, leagueId, userId, entryFeeCents) {
    let regCreated = false;
    let payCreated = false;
    let wtCreated = 0;
    await prisma.$transaction(async (tx) => {
        const existing = await tx.leagueRegistration.findUnique({
            where: { leagueId_userId: { leagueId, userId } },
        });
        let regId;
        if (existing) {
            regId = existing.id;
            if (existing.status !== client_1.RegistrationStatus.APPROVED || !existing.approvedAt) {
                await tx.leagueRegistration.update({
                    where: { id: existing.id },
                    data: {
                        status: client_1.RegistrationStatus.APPROVED,
                        approvedAt: new Date(),
                    },
                });
                regCreated = true;
            }
        }
        else {
            const created = await tx.leagueRegistration.create({
                data: {
                    leagueId,
                    userId,
                    status: client_1.RegistrationStatus.APPROVED,
                    approvedAt: new Date(),
                },
            });
            regId = created.id;
            regCreated = true;
        }
        const existingPay = await tx.payment.findUnique({
            where: { leagueRegistrationId: regId },
        });
        if (!existingPay) {
            await tx.payment.create({
                data: {
                    leagueRegistrationId: regId,
                    amountCents: entryFeeCents,
                    currency: 'usd',
                    status: client_1.PaymentStatus.SUCCEEDED,
                    paidAt: new Date(),
                    stripePaymentIntentId: `seed_pi_${regId.replace(/[^a-z0-9]/gi, '').slice(0, 24)}`,
                },
            });
            payCreated = true;
        }
        else if (existingPay.status !== client_1.PaymentStatus.SUCCEEDED) {
            await tx.payment.update({
                where: { id: existingPay.id },
                data: {
                    status: client_1.PaymentStatus.SUCCEEDED,
                    paidAt: new Date(),
                    amountCents: entryFeeCents,
                },
            });
            payCreated = true;
        }
        if (entryFeeCents <= 0) {
            await tx.userWallet.upsert({
                where: { userId },
                create: { userId, balanceCents: 0 },
                update: {},
            });
            return;
        }
        const existingEntry = await tx.walletTransaction.findFirst({
            where: {
                userId,
                type: client_1.WalletTransactionType.LEAGUE_ENTRY,
                referenceType: 'LeagueRegistration',
                referenceId: regId,
            },
        });
        if (existingEntry) {
            return;
        }
        const walletRow = await tx.userWallet.findUnique({ where: { userId } });
        let balance = walletRow?.balanceCents ?? 0;
        if (balance < entryFeeCents) {
            const topUp = entryFeeCents - balance + 100_000;
            const afterTopUp = balance + topUp;
            await tx.userWallet.upsert({
                where: { userId },
                create: { userId, balanceCents: afterTopUp },
                update: { balanceCents: afterTopUp },
            });
            await tx.walletTransaction.create({
                data: {
                    userId,
                    amountCents: topUp,
                    type: client_1.WalletTransactionType.ADJUSTMENT,
                    referenceType: 'SeedTopUp',
                    referenceId: leagueId,
                    balanceCentsAfter: afterTopUp,
                },
            });
            balance = afterTopUp;
            wtCreated++;
        }
        const afterDebit = balance - entryFeeCents;
        await tx.userWallet.upsert({
            where: { userId },
            create: { userId, balanceCents: afterDebit },
            update: { balanceCents: afterDebit },
        });
        await tx.walletTransaction.create({
            data: {
                userId,
                amountCents: -entryFeeCents,
                type: client_1.WalletTransactionType.LEAGUE_ENTRY,
                referenceType: 'LeagueRegistration',
                referenceId: regId,
                balanceCentsAfter: afterDebit,
            },
        });
        wtCreated++;
    });
    return { regCreated, payCreated, wtCreated };
}
//# sourceMappingURL=full-season.seeder.js.map