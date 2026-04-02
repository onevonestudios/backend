"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.STATUSES_ELIGIBLE_FOR_BACKFILL = void 0;
exports.seedScheduledMatchResults = seedScheduledMatchResults;
const client_1 = require("@prisma/client");
function randomScore() {
    const p1 = Math.floor(Math.random() * 6);
    const p2 = Math.floor(Math.random() * 6);
    if (p1 === p2) {
        return Math.random() < 0.5 ? { p1: p1 + 1, p2 } : { p1, p2: p2 + 1 };
    }
    return { p1, p2 };
}
function resultLabel(userScore, oppScore) {
    if (userScore > oppScore) {
        return 'win';
    }
    if (userScore < oppScore) {
        return 'loss';
    }
    return 'draw';
}
exports.STATUSES_ELIGIBLE_FOR_BACKFILL = [
    client_1.MatchStatus.SCHEDULED,
    client_1.MatchStatus.IN_PROGRESS,
    client_1.MatchStatus.COMPLETED,
];
async function seedScheduledMatchResults(prisma, options) {
    const leagueFilter = options?.leagueNameContains?.trim();
    const limit = options?.limit;
    const eligibleWhere = {
        status: { in: exports.STATUSES_ELIGIBLE_FOR_BACKFILL },
        NOT: {
            result: {
                isNot: null,
            },
        },
        ...(leagueFilter
            ? {
                league: {
                    name: { contains: leagueFilter, mode: 'insensitive' },
                },
            }
            : {}),
    };
    const matches = await prisma.match.findMany({
        where: eligibleWhere,
        include: {
            league: { select: { name: true } },
        },
        orderBy: { scheduledDate: 'asc' },
        ...(typeof limit === 'number' && limit > 0 ? { take: limit } : {}),
    });
    const seasonIdSet = new Set();
    const userIdSet = new Set();
    const details = [];
    const modes = ['manual', 'ocr_auto', 'auto_confirmed'];
    for (let i = 0; i < matches.length; i++) {
        const m = matches[i];
        const { p1, p2 } = randomScore();
        const mode = modes[i % modes.length];
        const submitterIsP1 = i % 2 === 0;
        const submittedBy = submitterIsP1 ? m.player1Id : m.player2Id;
        const opponentId = submitterIsP1 ? m.player2Id : m.player1Id;
        let confirmedBy;
        let screenshotUrl = null;
        let ocrDetectedScore = null;
        if (mode === 'manual') {
            confirmedBy = opponentId;
        }
        else {
            confirmedBy = submittedBy;
        }
        if (mode === 'ocr_auto') {
            screenshotUrl = 'seed://scheduled-match-results/ocr-placeholder';
            ocrDetectedScore = `${p1}-${p2}`;
        }
        const now = new Date();
        const scoreStr = `${p1}-${p2}`;
        await prisma.$transaction(async (tx) => {
            const result = await tx.matchResult.create({
                data: {
                    matchId: m.id,
                    player1Score: p1,
                    player2Score: p2,
                    submittedBy,
                    confirmedBy,
                    status: client_1.ResultStatus.CONFIRMED,
                    confirmedAt: now,
                    screenshotUrl,
                    ocrDetectedScore,
                    ocrDetectedPlayer1: null,
                    ocrDetectedPlayer2: null,
                    ocrFailureReason: null,
                    statisticsProcessedAt: null,
                },
            });
            await tx.match.update({
                where: { id: m.id },
                data: {
                    status: client_1.MatchStatus.COMPLETED,
                    resultId: result.id,
                },
            });
            await tx.matchHistory.create({
                data: {
                    userId: m.player1Id,
                    matchId: m.id,
                    opponentId: m.player2Id,
                    result: resultLabel(p1, p2),
                    score: scoreStr,
                    date: now,
                },
            });
            await tx.matchHistory.create({
                data: {
                    userId: m.player2Id,
                    matchId: m.id,
                    opponentId: m.player1Id,
                    result: resultLabel(p2, p1),
                    score: `${p2}-${p1}`,
                    date: now,
                },
            });
        });
        seasonIdSet.add(m.seasonId);
        userIdSet.add(m.player1Id);
        userIdSet.add(m.player2Id);
        details.push({
            matchId: m.id,
            leagueName: m.league.name,
            mode,
            score: scoreStr,
        });
    }
    return {
        filledCount: matches.length,
        seasonIds: [...seasonIdSet],
        userIds: [...userIdSet],
        details,
    };
}
//# sourceMappingURL=scheduled-match-results.seeder.js.map