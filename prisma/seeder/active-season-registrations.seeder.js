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
exports.seedActiveSeasonRegistrations = seedActiveSeasonRegistrations;
const client_1 = require("@prisma/client");
const bcrypt = __importStar(require("bcrypt"));
const full_season_seeder_1 = require("./full-season.seeder");
const SKILL_TIERS = ['ELITE', 'ADVANCED', 'INTERMEDIATE', 'BEGINNER'];
const MIN_PLAYERS_PER_LEAGUE = 16;
const USERS_PER_TIER = 16;
const DEFAULT_TIER_MIN_POINTS = {
    BEGINNER: 0,
    INTERMEDIATE: 201,
    ADVANCED: 501,
    ELITE: 1501,
};
function buildDisplayName(index) {
    if (index < full_season_seeder_1.FULL_SEASON_DISPLAY_NAMES.length) {
        return full_season_seeder_1.FULL_SEASON_DISPLAY_NAMES[index];
    }
    return `SeedExtra${index - full_season_seeder_1.FULL_SEASON_DISPLAY_NAMES.length + 1}`;
}
function skillTierForUserIndex(index) {
    return SKILL_TIERS[Math.floor(index / USERS_PER_TIER)];
}
function seedEmail(displayName) {
    return `seed.${displayName.toLowerCase()}@example.com`;
}
async function loadTierMinimumPoints(prisma) {
    const rows = await prisma.rankThreshold.findMany({
        select: { tier: true, minPoints: true },
    });
    const floors = { ...DEFAULT_TIER_MIN_POINTS };
    for (const row of rows) {
        floors[row.tier] = row.minPoints;
    }
    if (rows.length === 0) {
        console.log('ℹ️  No rows in rank_thresholds; using bootstrap defaults (0 / 201 / 501 / 1501).\n');
    }
    else {
        console.log(`📊 Rank floors from DB: ${SKILL_TIERS.map((t) => `${t}≥${floors[t]}`).join(', ')}\n`);
    }
    return floors;
}
async function seedActiveSeasonRegistrations(prisma) {
    console.log('🌱 Active season registrations + payments seeder\n');
    const totalUsers = USERS_PER_TIER * SKILL_TIERS.length;
    const passwordHash = await bcrypt.hash('Password123!', 12);
    const tierMinPoints = await loadTierMinimumPoints(prisma);
    const season = (await prisma.season.findFirst({
        where: { status: client_1.SeasonPeriodStatus.ACTIVE },
        orderBy: { startDate: 'desc' },
    })) ??
        (await prisma.season.findFirst({
            where: { leagues: { some: {} } },
            orderBy: { startDate: 'desc' },
        }));
    if (!season) {
        console.log('⚠️  No season found. Create a season and leagues first. Skipping.');
        return;
    }
    console.log(`📅 Using season: ${season.name} (${season.id}) — period status: ${season.status}`);
    const leagues = await prisma.league.findMany({
        where: {
            seasonId: season.id,
            status: {
                notIn: [client_1.LeagueStatus.COMPLETED, client_1.LeagueStatus.CANCELLED],
            },
        },
        include: {
            seasonTier: true,
            division: true,
        },
    });
    if (leagues.length === 0) {
        console.log('⚠️  No leagues for this season. Skipping.');
        return;
    }
    console.log(`🏟  Leagues to fill: ${leagues.length}`);
    const usersByTier = new Map();
    for (const t of SKILL_TIERS) {
        usersByTier.set(t, []);
    }
    for (let i = 0; i < totalUsers; i++) {
        const displayName = buildDisplayName(i);
        const skillTier = skillTierForUserIndex(i);
        const email = seedEmail(displayName);
        const existing = await prisma.user.findUnique({
            where: { email },
            select: {
                id: true,
                email: true,
                rankPointsCompetitive: true,
                profile: true,
            },
        });
        let userId;
        const floor = tierMinPoints[skillTier];
        if (existing) {
            userId = existing.id;
            if (!existing.email?.endsWith('@example.com')) {
                console.log(`⚠️  Skip non-seed email collision: ${email}`);
                continue;
            }
            await prisma.user.update({
                where: { id: userId },
                data: {
                    skillTier,
                    rankPointsTotal: floor,
                    rankPointsAdjustment: floor - existing.rankPointsCompetitive,
                },
            });
            if (!existing.profile) {
                await prisma.profile.create({
                    data: { userId, displayName },
                });
            }
            else if (existing.profile.displayName !== displayName) {
                await prisma.profile.update({
                    where: { userId },
                    data: { displayName },
                });
            }
        }
        else {
            const created = await prisma.user.create({
                data: {
                    email,
                    password: passwordHash,
                    firstName: displayName.slice(0, 4),
                    lastName: `Seed${i}`,
                    emailVerified: true,
                    skillTier,
                    rankPointsTotal: floor,
                    rankPointsCompetitive: 0,
                    rankPointsAdjustment: floor,
                    profile: { create: { displayName } },
                },
                select: { id: true },
            });
            userId = created.id;
        }
        usersByTier.get(skillTier).push({ id: userId, displayName });
    }
    console.log(`👥 Seed users ensured (per tier): ${SKILL_TIERS.map((t) => `${t}=${usersByTier.get(t)?.length ?? 0}`).join(', ')}`);
    let registrationsTouched = 0;
    let paymentsTouched = 0;
    let walletTxCreated = 0;
    for (const league of leagues) {
        const leagueTier = league.seasonTier?.tier ?? league.tiers[0] ?? null;
        if (!leagueTier) {
            console.log(`  ⚠️  League ${league.name}: no tier; skip`);
            continue;
        }
        if (league.maxPlayers < MIN_PLAYERS_PER_LEAGUE) {
            console.log(`  ⚠️  League ${league.name}: maxPlayers ${league.maxPlayers} < ${MIN_PLAYERS_PER_LEAGUE}; skip`);
            continue;
        }
        const entryFeeCents = league.entryFeeCentsAtCreation ?? league.seasonTier?.entryFeeCents ?? 0;
        const approvedCount = await prisma.leagueRegistration.count({
            where: { leagueId: league.id, status: client_1.RegistrationStatus.APPROVED },
        });
        if (approvedCount >= MIN_PLAYERS_PER_LEAGUE) {
            console.log(`  ℹ️  League ${league.name}: already ${approvedCount} approved (>= ${MIN_PLAYERS_PER_LEAGUE})`);
            continue;
        }
        const needed = Math.min(MIN_PLAYERS_PER_LEAGUE - approvedCount, league.maxPlayers - approvedCount);
        if (needed <= 0) {
            continue;
        }
        const pool = usersByTier.get(leagueTier) ?? [];
        const registeredIds = new Set((await prisma.leagueRegistration.findMany({
            where: { leagueId: league.id },
            select: { userId: true },
        })).map((r) => r.userId));
        const candidates = pool.filter((u) => !registeredIds.has(u.id)).slice(0, needed);
        if (candidates.length < needed) {
            console.log(`  ⚠️  League ${league.name} (${leagueTier}): need ${needed} players but only ${candidates.length} available in tier pool`);
        }
        for (const { id: userId } of candidates) {
            const { regCreated, payCreated, wtCreated } = await seedRegistrationPaymentWallet(prisma, league.id, userId, entryFeeCents);
            if (regCreated) {
                registrationsTouched++;
            }
            if (payCreated) {
                paymentsTouched++;
            }
            walletTxCreated += wtCreated;
        }
        console.log(`  ✅ League ${league.name}: added up to ${candidates.length} seed registration(s) (fee ${entryFeeCents}¢)`);
    }
    console.log('\n📌 Summary');
    console.log(`   Registrations updated/created: ${registrationsTouched}`);
    console.log(`   Payments created/updated: ${paymentsTouched}`);
    console.log(`   New wallet transactions: ${walletTxCreated}`);
    console.log('\n✅ Active season registrations seeder complete.\n');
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
    return { regCreated, payCreated, wtCreated: wtCreated };
}
//# sourceMappingURL=active-season-registrations.seeder.js.map