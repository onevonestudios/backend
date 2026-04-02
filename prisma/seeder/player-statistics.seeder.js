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
exports.seedPlayerStatistics = seedPlayerStatistics;
const client_1 = require("@prisma/client");
const bcrypt = __importStar(require("bcrypt"));
const players = [
    { firstName: 'Alex', lastName: 'Martinez', email: 'alex.martinez@example.com', displayName: 'AlexM', skillLevel: 'ELITE' },
    { firstName: 'Jordan', lastName: 'Smith', email: 'jordan.smith@example.com', displayName: 'JordanS', skillLevel: 'ELITE' },
    { firstName: 'Taylor', lastName: 'Johnson', email: 'taylor.johnson@example.com', displayName: 'TaylorJ', skillLevel: 'ADVANCED' },
    { firstName: 'Morgan', lastName: 'Williams', email: 'morgan.williams@example.com', displayName: 'MorganW', skillLevel: 'ADVANCED' },
    { firstName: 'Casey', lastName: 'Brown', email: 'casey.brown@example.com', displayName: 'CaseyB', skillLevel: 'ADVANCED' },
    { firstName: 'Riley', lastName: 'Davis', email: 'riley.davis@example.com', displayName: 'RileyD', skillLevel: 'INTERMEDIATE' },
    { firstName: 'Quinn', lastName: 'Miller', email: 'quinn.miller@example.com', displayName: 'QuinnM', skillLevel: 'INTERMEDIATE' },
    { firstName: 'Sage', lastName: 'Wilson', email: 'sage.wilson@example.com', displayName: 'SageW', skillLevel: 'INTERMEDIATE' },
    { firstName: 'Blake', lastName: 'Moore', email: 'blake.moore@example.com', displayName: 'BlakeM', skillLevel: 'BEGINNER' },
    { firstName: 'Cameron', lastName: 'Taylor', email: 'cameron.taylor@example.com', displayName: 'CameronT', skillLevel: 'BEGINNER' },
    { firstName: 'Dakota', lastName: 'Anderson', email: 'dakota.anderson@example.com', displayName: 'DakotaA', skillLevel: 'BEGINNER' },
    { firstName: 'Emery', lastName: 'Thomas', email: 'emery.thomas@example.com', displayName: 'EmeryT', skillLevel: 'BEGINNER' },
    { firstName: 'Finley', lastName: 'Jackson', email: 'finley.jackson@example.com', displayName: 'FinleyJ', skillLevel: 'BEGINNER' },
    { firstName: 'Harper', lastName: 'White', email: 'harper.white@example.com', displayName: 'HarperW', skillLevel: 'INTERMEDIATE' },
    { firstName: 'Hayden', lastName: 'Harris', email: 'hayden.harris@example.com', displayName: 'HaydenH', skillLevel: 'ADVANCED' },
    { firstName: 'Jamie', lastName: 'Martin', email: 'jamie.martin@example.com', displayName: 'JamieM', skillLevel: 'ELITE' },
    { firstName: 'Kendall', lastName: 'Thompson', email: 'kendall.thompson@example.com', displayName: 'KendallT', skillLevel: 'ADVANCED' },
    { firstName: 'Logan', lastName: 'Garcia', email: 'logan.garcia@example.com', displayName: 'LoganG', skillLevel: 'INTERMEDIATE' },
    { firstName: 'Parker', lastName: 'Martinez', email: 'parker.martinez@example.com', displayName: 'ParkerM', skillLevel: 'BEGINNER' },
    { firstName: 'Reese', lastName: 'Robinson', email: 'reese.robinson@example.com', displayName: 'ReeseR', skillLevel: 'ELITE' },
];
function generateScore(player1Skill, player2Skill) {
    const skillValues = { ELITE: 4, ADVANCED: 3, INTERMEDIATE: 2, BEGINNER: 1 };
    const p1Skill = skillValues[player1Skill];
    const p2Skill = skillValues[player2Skill];
    const skillDiff = p1Skill - p2Skill;
    const baseP1Goals = Math.max(0, Math.min(5, 2 + skillDiff + Math.floor(Math.random() * 3)));
    const baseP2Goals = Math.max(0, Math.min(5, 2 - skillDiff + Math.floor(Math.random() * 3)));
    const p1Score = Math.max(0, Math.min(7, baseP1Goals + Math.floor(Math.random() * 2) - 1));
    const p2Score = Math.max(0, Math.min(7, baseP2Goals + Math.floor(Math.random() * 2) - 1));
    if (p1Score === p2Score) {
        const random = Math.random();
        if (random < 0.3) {
            return { player1Score: p1Score, player2Score: p2Score };
        }
        else if (random < 0.65) {
            return { player1Score: p1Score + 1, player2Score: p2Score };
        }
        else {
            return { player1Score: p1Score, player2Score: p2Score + 1 };
        }
    }
    return { player1Score: p1Score, player2Score: p2Score };
}
async function seedPlayerStatistics(prisma) {
    console.log('🌱 Starting player statistics seeder...');
    const league = await prisma.league.findFirst({
        where: {
            status: { in: [client_1.LeagueStatus.REGISTRATION_OPEN, client_1.LeagueStatus.IN_PROGRESS] },
            gameVersion: 'FC25',
        },
        include: {
            leagueSeasons: {
                where: {
                    status: { in: [client_1.SeasonStatus.UPCOMING, client_1.SeasonStatus.IN_PROGRESS] },
                },
                orderBy: { createdAt: 'desc' },
                take: 1,
            },
        },
    });
    if (!league || league.leagueSeasons.length === 0) {
        console.log('⚠️  No active league/season found. Please run division seeder first.');
        return;
    }
    const season = league.leagueSeasons[0];
    console.log(`📊 Using league: ${league.name} (${league.id})`);
    console.log(`📅 Using season: ${season.name} (${season.id})`);
    if (season.status === client_1.SeasonStatus.UPCOMING) {
        await prisma.leagueSeason.update({
            where: { id: season.id },
            data: { status: client_1.SeasonStatus.IN_PROGRESS },
        });
    }
    if (league.status === client_1.LeagueStatus.REGISTRATION_OPEN) {
        await prisma.league.update({
            where: { id: league.id },
            data: { status: client_1.LeagueStatus.IN_PROGRESS },
        });
    }
    const createdPlayers = [];
    for (const playerData of players) {
        let player = await prisma.user.findUnique({
            where: { email: playerData.email },
            include: { profile: true },
        });
        if (!player) {
            const passwordHash = await bcrypt.hash('Password123!', 12);
            player = await prisma.user.create({
                data: {
                    email: playerData.email,
                    firstName: playerData.firstName,
                    lastName: playerData.lastName,
                    password: passwordHash,
                    emailVerified: true,
                    profile: {
                        create: {
                            displayName: playerData.displayName,
                        },
                    },
                },
                include: { profile: true },
            });
            console.log(`  ✅ Created player: ${playerData.displayName}`);
        }
        else {
            console.log(`  ⚠️  Player already exists: ${playerData.displayName}`);
        }
        const existingRegistration = await prisma.leagueRegistration.findUnique({
            where: {
                leagueId_userId: {
                    leagueId: league.id,
                    userId: player.id,
                },
            },
        });
        if (!existingRegistration) {
            await prisma.leagueRegistration.create({
                data: {
                    leagueId: league.id,
                    userId: player.id,
                    status: 'APPROVED',
                    approvedAt: new Date(),
                },
            });
            console.log(`  ✅ Registered ${playerData.displayName} in league`);
        }
        createdPlayers.push({
            id: player.id,
            skillLevel: playerData.skillLevel,
            displayName: playerData.displayName,
        });
    }
    console.log(`\n👥 Total players: ${createdPlayers.length}`);
    const matches = [];
    const matchResults = [];
    const statsMap = new Map();
    createdPlayers.forEach((player) => {
        statsMap.set(player.id, {
            userId: player.id,
            matchesPlayed: 0,
            wins: 0,
            draws: 0,
            losses: 0,
            goalsFor: 0,
            goalsAgainst: 0,
            points: 0,
        });
    });
    const startDate = new Date(season.startDate);
    let matchDate = new Date(startDate);
    matchDate.setDate(matchDate.getDate() + 7);
    for (let i = 0; i < createdPlayers.length; i++) {
        for (let j = i + 1; j < createdPlayers.length; j++) {
            const player1 = createdPlayers[i];
            const player2 = createdPlayers[j];
            const { player1Score, player2Score } = generateScore(player1.skillLevel, player2.skillLevel);
            const match = await prisma.match.create({
                data: {
                    leagueId: league.id,
                    seasonId: season.id,
                    player1Id: player1.id,
                    player2Id: player2.id,
                    scheduledDate: matchDate,
                    status: client_1.MatchStatus.COMPLETED,
                },
            });
            const result = await prisma.matchResult.create({
                data: {
                    matchId: match.id,
                    player1Score,
                    player2Score,
                    submittedBy: player1.id,
                    confirmedBy: player2.id,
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
            const p1Stats = statsMap.get(player1.id);
            const p2Stats = statsMap.get(player2.id);
            p1Stats.matchesPlayed += 1;
            p1Stats.goalsFor += player1Score;
            p1Stats.goalsAgainst += player2Score;
            p2Stats.matchesPlayed += 1;
            p2Stats.goalsFor += player2Score;
            p2Stats.goalsAgainst += player1Score;
            if (player1Score > player2Score) {
                p1Stats.wins += 1;
                p1Stats.points += 3;
                p2Stats.losses += 1;
            }
            else if (player2Score > player1Score) {
                p2Stats.wins += 1;
                p2Stats.points += 3;
                p1Stats.losses += 1;
            }
            else {
                p1Stats.draws += 1;
                p1Stats.points += 1;
                p2Stats.draws += 1;
                p2Stats.points += 1;
            }
            const p1Result = player1Score > player2Score ? 'win' : player1Score < player2Score ? 'loss' : 'draw';
            const p2Result = player2Score > player1Score ? 'win' : player2Score < player1Score ? 'loss' : 'draw';
            await prisma.matchHistory.createMany({
                data: [
                    {
                        userId: player1.id,
                        matchId: match.id,
                        opponentId: player2.id,
                        result: p1Result,
                        score: `${player1Score}-${player2Score}`,
                        date: matchDate,
                    },
                    {
                        userId: player2.id,
                        matchId: match.id,
                        opponentId: player1.id,
                        result: p2Result,
                        score: `${player2Score}-${player1Score}`,
                        date: matchDate,
                    },
                ],
            });
            matches.push(match);
            matchResults.push(result);
            matchDate = new Date(matchDate.getTime() + Math.random() * 2 * 24 * 60 * 60 * 1000);
        }
    }
    console.log(`\n⚽ Created ${matches.length} matches`);
    const statsArray = Array.from(statsMap.values());
    let statsCreated = 0;
    for (const stats of statsArray) {
        await prisma.playerStatistics.upsert({
            where: {
                userId_leagueId_seasonId: {
                    userId: stats.userId,
                    leagueId: league.id,
                    seasonId: season.id,
                },
            },
            update: stats,
            create: {
                ...stats,
                leagueId: league.id,
                seasonId: season.id,
            },
        });
        statsCreated++;
    }
    console.log(`📈 Created/updated ${statsCreated} player statistics records`);
    console.log('\n🏆 Top 5 Standings:');
    const topStats = await prisma.playerStatistics.findMany({
        where: {
            leagueId: league.id,
            seasonId: season.id,
        },
        include: {
            user: {
                include: {
                    profile: true,
                },
            },
        },
        orderBy: [
            { points: 'desc' },
            { goalsFor: 'desc' },
            { goalsAgainst: 'asc' },
        ],
        take: 5,
    });
    topStats.forEach((stat, index) => {
        const displayName = stat.user.profile?.displayName || stat.user.email || 'Unknown';
        console.log(`  ${index + 1}. ${displayName.padEnd(15)} | Pts: ${stat.points.toString().padStart(2)} | W: ${stat.wins} | D: ${stat.draws} | L: ${stat.losses} | GF: ${stat.goalsFor} | GA: ${stat.goalsAgainst} | GD: ${stat.goalsFor - stat.goalsAgainst}`);
    });
    console.log('\n✅ Player statistics seeder completed successfully!');
}
//# sourceMappingURL=player-statistics.seeder.js.map