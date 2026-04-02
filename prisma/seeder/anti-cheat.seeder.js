"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.seedAntiCheat = seedAntiCheat;
const crypto_1 = require("crypto");
function roomCode() {
    return (0, crypto_1.randomBytes)(3).toString('hex').toUpperCase();
}
function fakeHash() {
    return (0, crypto_1.randomBytes)(32).toString('hex');
}
function hoursAgo(h) {
    return new Date(Date.now() - h * 3600_000);
}
function daysAgo(d) {
    return new Date(Date.now() - d * 86400_000);
}
function minutesAgo(m) {
    return new Date(Date.now() - m * 60_000);
}
async function seedAntiCheat(prisma) {
    console.log('🛡️  Starting anti-cheat data seeder...\n');
    const matches = await prisma.match.findMany({
        where: {
            status: { in: ['COMPLETED', 'IN_PROGRESS'] },
            matchRoom: null,
        },
        select: {
            id: true,
            player1Id: true,
            player2Id: true,
            leagueId: true,
            seasonId: true,
        },
        take: 12,
        orderBy: { scheduledDate: 'desc' },
    });
    if (matches.length < 4) {
        console.log(`⚠️  Found only ${matches.length} eligible matches (need at least 4). Creating synthetic matches...`);
        const users = await prisma.user.findMany({
            where: { role: 'USER' },
            select: { id: true },
            take: 6,
        });
        if (users.length < 2) {
            console.log('❌ Need at least 2 user accounts. Aborting.');
            return;
        }
        const season = await prisma.leagueSeason.findFirst({
            select: { id: true, leagueId: true },
            orderBy: { createdAt: 'desc' },
        });
        if (!season) {
            console.log('❌ No league season found. Aborting.');
            return;
        }
        const needed = 12 - matches.length;
        for (let i = 0; i < needed; i++) {
            const p1 = users[i % users.length];
            const p2 = users[(i + 1) % users.length];
            if (p1.id === p2.id)
                continue;
            const m = await prisma.match.create({
                data: {
                    leagueId: season.leagueId,
                    seasonId: season.id,
                    player1Id: p1.id,
                    player2Id: p2.id,
                    scheduledDate: daysAgo(i + 1),
                    status: 'COMPLETED',
                },
            });
            matches.push({
                id: m.id,
                player1Id: m.player1Id,
                player2Id: m.player2Id,
                leagueId: season.leagueId,
                seasonId: season.id,
            });
        }
    }
    const pairs = matches.slice(0, 12).map((m) => ({
        matchId: m.id,
        player1Id: m.player1Id,
        player2Id: m.player2Id,
    }));
    console.log(`   Using ${pairs.length} matches for anti-cheat seed data.\n`);
    const existingConfig = await prisma.riskThresholdConfig.findFirst({ where: { isActive: true } });
    if (!existingConfig) {
        await prisma.riskThresholdConfig.create({
            data: {
                version: 1,
                isActive: true,
                autoApproveMax: 30,
                softFlagMax: 50,
                hardFlagMax: 70,
                factorWeights: {
                    DURATION_TOO_SHORT: 30,
                    DURATION_TOO_LONG: 15,
                    PROOF_QUALITY_INSUFFICIENT: 25,
                    STREAM_INVALID: 40,
                    OPPONENT_PATTERN: 20,
                    SUBMISSION_DELAY: 15,
                    HISTORICAL_FLAGS: 25,
                    NEW_ACCOUNT: 10,
                    DUPLICATE_MEDIA: 50,
                    METADATA_MISMATCH: 35,
                },
                autoConfirmDelayMs: BigInt(86400000),
            },
        });
        console.log('   ✅ Risk threshold config v1 created');
    }
    const scenarios = [
        {
            label: 'Clean auto-approved',
            roomStatus: 'COMPLETED',
            riskScore: 15,
            riskAction: 'AUTO_APPROVE',
            reviewDecision: null,
            hasProofs: true,
            hasStream: false,
            proofStatus: 'VALID',
            factors: [
                { type: 'NEW_ACCOUNT', points: 5, details: 'Account age < 30 days' },
                { type: 'LATE_PROOF', points: 10, details: 'Proof submitted 8 min after deadline' },
            ],
        },
        {
            label: 'Clean with stream',
            roomStatus: 'COMPLETED',
            riskScore: 8,
            riskAction: 'AUTO_APPROVE',
            reviewDecision: null,
            hasProofs: true,
            hasStream: true,
            proofStatus: 'VALID',
            factors: [
                { type: 'NEW_ACCOUNT', points: 8, details: 'Account age < 30 days' },
            ],
        },
        {
            label: 'Soft-flagged pending review',
            roomStatus: 'COMPLETED',
            riskScore: 42,
            riskAction: 'SOFT_FLAG',
            reviewDecision: 'PENDING',
            hasProofs: true,
            hasStream: false,
            proofStatus: 'PENDING',
            factors: [
                { type: 'SKILL_DISPARITY', points: 15, details: 'Large skill gap between players' },
                { type: 'SUSPICIOUS_METADATA', points: 12, details: 'EXIF data inconsistency' },
                { type: 'LATE_PROOF', points: 15, details: 'Proof submitted after deadline' },
            ],
        },
        {
            label: 'Soft-flagged approved',
            roomStatus: 'COMPLETED',
            riskScore: 38,
            riskAction: 'SOFT_FLAG',
            reviewDecision: 'APPROVED',
            hasProofs: true,
            hasStream: true,
            proofStatus: 'VALID',
            factors: [
                { type: 'RAPID_MATCH', points: 20, details: '3 matches within 1 hour' },
                { type: 'LOW_REPUTATION', points: 18, details: 'Reputation score below 300' },
            ],
        },
        {
            label: 'Hard-flagged pending',
            roomStatus: 'COMPLETED',
            riskScore: 65,
            riskAction: 'HARD_FLAG',
            reviewDecision: 'PENDING',
            hasProofs: true,
            hasStream: false,
            proofStatus: 'INVALID',
            factors: [
                { type: 'DUPLICATE_HASH', points: 25, details: 'Screenshot hash matches previous submission' },
                { type: 'SCORE_MISMATCH', points: 20, details: 'Players reported different scores' },
                { type: 'SUSPICIOUS_METADATA', points: 20, details: 'Screenshot timestamp outside match window' },
            ],
        },
        {
            label: 'Hard-flagged rejected (fraud)',
            roomStatus: 'COMPLETED',
            riskScore: 72,
            riskAction: 'HARD_FLAG',
            reviewDecision: 'REJECTED',
            hasProofs: true,
            hasStream: false,
            proofStatus: 'INVALID',
            factors: [
                { type: 'DUPLICATE_HASH', points: 30, details: 'Perceptual hash match: 98% similarity' },
                { type: 'NO_PROOF', points: 22, details: 'Player 2 never submitted proof' },
                { type: 'SCORE_MISMATCH', points: 20, details: 'Reported scores differ by 4 goals' },
            ],
        },
        {
            label: 'Blocked match',
            roomStatus: 'COMPLETED',
            riskScore: 85,
            riskAction: 'BLOCK',
            reviewDecision: 'REJECTED',
            hasProofs: false,
            hasStream: false,
            proofStatus: 'PENDING',
            factors: [
                { type: 'DUPLICATE_HASH', points: 30, details: 'Exact file hash reuse from 2 weeks ago' },
                { type: 'LOW_REPUTATION', points: 25, details: 'Reputation score: 50' },
                { type: 'RAPID_MATCH', points: 30, details: '8 matches in 2 hours' },
            ],
        },
        {
            label: 'Escalated match',
            roomStatus: 'COMPLETED',
            riskScore: 55,
            riskAction: 'HARD_FLAG',
            reviewDecision: 'ESCALATED',
            hasProofs: true,
            hasStream: false,
            proofStatus: 'PENDING',
            factors: [
                { type: 'SCORE_MISMATCH', points: 25, details: 'OCR detected different score than reported' },
                { type: 'SUSPICIOUS_METADATA', points: 15, details: 'Image edited in Photoshop' },
                { type: 'SKILL_DISPARITY', points: 15, details: 'Elite vs Beginner' },
            ],
        },
        {
            label: 'Info requested',
            roomStatus: 'COMPLETED',
            riskScore: 48,
            riskAction: 'SOFT_FLAG',
            reviewDecision: 'INFO_REQUESTED',
            hasProofs: true,
            hasStream: false,
            proofStatus: 'PENDING',
            factors: [
                { type: 'NO_PROOF', points: 18, details: 'Only 1 of 2 players submitted proof' },
                { type: 'LATE_PROOF', points: 15, details: 'Proof was 12 minutes late' },
                { type: 'NEW_ACCOUNT', points: 15, details: 'Account created 3 days ago' },
            ],
        },
        {
            label: 'Active room (in progress)',
            roomStatus: 'ACTIVE',
            riskScore: 0,
            riskAction: 'AUTO_APPROVE',
            reviewDecision: null,
            hasProofs: false,
            hasStream: false,
            proofStatus: 'PENDING',
            factors: [],
        },
        {
            label: 'Waiting room',
            roomStatus: 'WAITING',
            riskScore: 0,
            riskAction: 'AUTO_APPROVE',
            reviewDecision: null,
            hasProofs: false,
            hasStream: false,
            proofStatus: 'PENDING',
            factors: [],
        },
        {
            label: 'Clean auto-approved (with video)',
            roomStatus: 'COMPLETED',
            riskScore: 5,
            riskAction: 'AUTO_APPROVE',
            reviewDecision: null,
            hasProofs: true,
            hasStream: false,
            proofStatus: 'VALID',
            factors: [
                { type: 'NEW_ACCOUNT', points: 5, details: 'Account age < 30 days' },
            ],
        },
    ];
    let roomsCreated = 0;
    let proofsCreated = 0;
    let reviewsCreated = 0;
    let riskAssessmentsCreated = 0;
    const playerIdsForReputation = new Set();
    for (let i = 0; i < Math.min(pairs.length, scenarios.length); i++) {
        const pair = pairs[i];
        const sc = scenarios[i];
        const code = roomCode();
        const isCompleted = sc.roomStatus === 'COMPLETED';
        const room = await prisma.matchRoom.create({
            data: {
                matchId: pair.matchId,
                roomCode: code,
                status: sc.roomStatus,
                expiresAt: isCompleted ? hoursAgo(1) : new Date(Date.now() + 3600_000),
                playerAJoinedAt: isCompleted || sc.roomStatus === 'ACTIVE' ? hoursAgo(3) : null,
                playerBJoinedAt: isCompleted || sc.roomStatus === 'ACTIVE' ? hoursAgo(3) : null,
                matchStartedAt: isCompleted || sc.roomStatus === 'ACTIVE' ? hoursAgo(2.5) : null,
                matchEndedAt: isCompleted ? hoursAgo(2) : null,
                proofDeadline: isCompleted ? hoursAgo(1.5) : null,
            },
        });
        roomsCreated++;
        playerIdsForReputation.add(pair.player1Id);
        playerIdsForReputation.add(pair.player2Id);
        if (sc.hasProofs) {
            const proofType = i % 3 === 0 ? 'VIDEO' : 'SCREENSHOT';
            await prisma.matchProof.createMany({
                data: [
                    {
                        matchRoomId: room.id,
                        playerId: pair.player1Id,
                        proofType: proofType,
                        fileUrl: `https://cdn.onevone.com/proofs/${fakeHash().slice(0, 16)}.${proofType === 'VIDEO' ? 'mp4' : 'png'}`,
                        fileHash: fakeHash(),
                        perceptualHash: proofType === 'SCREENSHOT' ? fakeHash().slice(0, 16) : null,
                        fileSizeBytes: proofType === 'VIDEO' ? 12_500_000 : 850_000,
                        metadata: { width: 1920, height: 1080, format: proofType === 'VIDEO' ? 'mp4' : 'png' },
                        validationStatus: sc.proofStatus,
                        validationErrors: sc.proofStatus === 'INVALID' ? ['Hash collision detected', 'Metadata timestamp mismatch'] : [],
                        submittedAt: hoursAgo(1.8),
                    },
                    {
                        matchRoomId: room.id,
                        playerId: pair.player2Id,
                        proofType: 'SCREENSHOT',
                        fileUrl: `https://cdn.onevone.com/proofs/${fakeHash().slice(0, 16)}.png`,
                        fileHash: fakeHash(),
                        perceptualHash: fakeHash().slice(0, 16),
                        fileSizeBytes: 920_000,
                        metadata: { width: 1920, height: 1080, format: 'png' },
                        validationStatus: sc.proofStatus,
                        validationErrors: [],
                        submittedAt: hoursAgo(1.7),
                    },
                ],
            });
            proofsCreated += 2;
        }
        if (sc.hasStream) {
            await prisma.matchStream.create({
                data: {
                    matchRoomId: room.id,
                    playerId: pair.player1Id,
                    platform: 'TWITCH',
                    streamUrl: `https://twitch.tv/player_${pair.player1Id.slice(0, 6)}`,
                    streamId: `twitch_${fakeHash().slice(0, 8)}`,
                    streamStartedAt: hoursAgo(3),
                    streamEndedAt: isCompleted ? hoursAgo(2) : null,
                    isLiveVerified: true,
                    vodAvailable: isCompleted,
                    validationStatus: 'VALID',
                },
            });
        }
        if (sc.riskScore > 0) {
            const normalizedScore = Math.min(100, sc.riskScore);
            await prisma.matchRiskAssessment.create({
                data: {
                    matchRoomId: room.id,
                    totalScore: sc.riskScore,
                    normalizedScore,
                    factors: JSON.parse(JSON.stringify(sc.factors)),
                    action: sc.riskAction,
                    assessedAt: hoursAgo(1.5),
                },
            });
            riskAssessmentsCreated++;
        }
        if (sc.reviewDecision) {
            const adminUser = await prisma.user.findFirst({
                where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] } },
                select: { id: true },
            });
            const isDecided = sc.reviewDecision !== 'PENDING';
            await prisma.matchReview.create({
                data: {
                    matchRoomId: room.id,
                    decision: sc.reviewDecision,
                    reviewerId: isDecided ? adminUser?.id ?? null : null,
                    reason: isDecided ? `${sc.label} — ${sc.riskAction} risk action` : null,
                    notes: isDecided ? `Reviewed during anti-cheat seed. Risk score: ${sc.riskScore}` : null,
                    reviewedAt: isDecided ? hoursAgo(0.5) : null,
                    createdAt: hoursAgo(1.5),
                },
            });
            reviewsCreated++;
        }
        console.log(`   ✅ Room ${code} — ${sc.label} (risk: ${sc.riskScore}, action: ${sc.riskAction})`);
    }
    const reputationScenarios = [
        { score: 750, verified: 42, flagged: 1, fraud: 0 },
        { score: 620, verified: 28, flagged: 3, fraud: 0 },
        { score: 500, verified: 12, flagged: 2, fraud: 0 },
        { score: 380, verified: 8, flagged: 5, fraud: 1 },
        { score: 150, verified: 3, flagged: 8, fraud: 3 },
        { score: 850, verified: 65, flagged: 0, fraud: 0 },
    ];
    const repEvents = [
        'MATCH_VERIFIED_AUTO',
        'MATCH_VERIFIED_STREAM',
        'FLAGGED_BUT_CLEARED',
        'FRAUD_CONFIRMED',
        'BAD_FAITH_DISPUTE',
        'MATCH_VERIFIED_AUTO',
    ];
    const playerIds = Array.from(playerIdsForReputation);
    let reputationsCreated = 0;
    for (let i = 0; i < Math.min(playerIds.length, reputationScenarios.length); i++) {
        const userId = playerIds[i];
        const sc = reputationScenarios[i];
        const existing = await prisma.playerReputation.findUnique({ where: { userId } });
        if (existing)
            continue;
        const rep = await prisma.playerReputation.create({
            data: {
                userId,
                reputationScore: sc.score,
                verifiedMatchesCount: sc.verified,
                flaggedMatchesCount: sc.flagged,
                fraudConfirmedCount: sc.fraud,
            },
        });
        const historyCount = Math.min(8, sc.verified + sc.flagged);
        let runningScore = 500;
        for (let j = 0; j < historyCount; j++) {
            const event = repEvents[j % repEvents.length];
            const delta = event.includes('FRAUD') || event.includes('BAD_FAITH')
                ? -(Math.floor(Math.random() * 30) + 10)
                : Math.floor(Math.random() * 10) + 1;
            const before = runningScore;
            runningScore = Math.max(0, Math.min(1000, runningScore + delta));
            await prisma.reputationHistory.create({
                data: {
                    reputationId: rep.id,
                    event,
                    scoreDelta: delta,
                    scoreBefore: before,
                    scoreAfter: runningScore,
                    matchId: pairs[j % pairs.length]?.matchId ?? null,
                    createdAt: daysAgo(historyCount - j),
                },
            });
        }
        reputationsCreated++;
    }
    const completedRooms = await prisma.matchRoom.findMany({
        where: { status: 'COMPLETED' },
        select: { id: true, matchId: true },
        take: 3,
    });
    let challengesCreated = 0;
    for (const room of completedRooms.slice(0, 2)) {
        const match = await prisma.match.findUnique({
            where: { id: room.matchId },
            select: { player1Id: true },
        });
        if (!match)
            continue;
        await prisma.proofChallenge.create({
            data: {
                matchRoomId: room.id,
                playerId: match.player1Id,
                triggeredAt: hoursAgo(2),
                deadline: hoursAgo(1.5),
                respondedAt: challengesCreated === 0 ? hoursAgo(1.7) : null,
                proofUrl: challengesCreated === 0
                    ? `https://cdn.onevone.com/challenges/${fakeHash().slice(0, 12)}.png`
                    : null,
                isValid: challengesCreated === 0 ? true : null,
            },
        });
        challengesCreated++;
    }
    console.log('\n🛡️  Anti-cheat seed complete!');
    console.log(`   Match rooms:       ${roomsCreated}`);
    console.log(`   Proofs:            ${proofsCreated}`);
    console.log(`   Risk assessments:  ${riskAssessmentsCreated}`);
    console.log(`   Reviews:           ${reviewsCreated}`);
    console.log(`   Reputations:       ${reputationsCreated}`);
    console.log(`   Proof challenges:  ${challengesCreated}`);
}
//# sourceMappingURL=anti-cheat.seeder.js.map