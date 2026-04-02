"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __generator = (this && this.__generator) || function (thisArg, body) {
    var _ = { label: 0, sent: function() { if (t[0] & 1) throw t[1]; return t[1]; }, trys: [], ops: [] }, f, y, t, g = Object.create((typeof Iterator === "function" ? Iterator : Object).prototype);
    return g.next = verb(0), g["throw"] = verb(1), g["return"] = verb(2), typeof Symbol === "function" && (g[Symbol.iterator] = function() { return this; }), g;
    function verb(n) { return function (v) { return step([n, v]); }; }
    function step(op) {
        if (f) throw new TypeError("Generator is already executing.");
        while (g && (g = 0, op[0] && (_ = 0)), _) try {
            if (f = 1, y && (t = op[0] & 2 ? y["return"] : op[0] ? y["throw"] || ((t = y["return"]) && t.call(y), 0) : y.next) && !(t = t.call(y, op[1])).done) return t;
            if (y = 0, t) op = [op[0] & 2, t.value];
            switch (op[0]) {
                case 0: case 1: t = op; break;
                case 4: _.label++; return { value: op[1], done: false };
                case 5: _.label++; y = op[1]; op = [0]; continue;
                case 7: op = _.ops.pop(); _.trys.pop(); continue;
                default:
                    if (!(t = _.trys, t = t.length > 0 && t[t.length - 1]) && (op[0] === 6 || op[0] === 2)) { _ = 0; continue; }
                    if (op[0] === 3 && (!t || (op[1] > t[0] && op[1] < t[3]))) { _.label = op[1]; break; }
                    if (op[0] === 6 && _.label < t[1]) { _.label = t[1]; t = op; break; }
                    if (t && _.label < t[2]) { _.label = t[2]; _.ops.push(op); break; }
                    if (t[2]) _.ops.pop();
                    _.trys.pop(); continue;
            }
            op = body.call(thisArg, _);
        } catch (e) { op = [6, e]; y = 0; } finally { f = t = 0; }
        if (op[0] & 5) throw op[1]; return { value: op[0] ? op[1] : void 0, done: true };
    }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PLUS_ALIAS_SEED_BASE_EMAILS = void 0;
exports.seedPlusAliasUsers = seedPlusAliasUsers;
var client_1 = require("@prisma/client");
var bcrypt = require("bcrypt");
/** Defaults aligned with test helpers / rank migration when DB has no or incomplete thresholds. */
var DEFAULT_TIER_BANDS = [
    // { tier: SkillTier.BEGINNER, minPoints: 0, maxPoints: 200 },
    { tier: client_1.SkillTier.INTERMEDIATE, minPoints: 201, maxPoints: 500 },
    { tier: client_1.SkillTier.ADVANCED, minPoints: 501, maxPoints: 1500 },
    { tier: client_1.SkillTier.ELITE, minPoints: 1501, maxPoints: null },
];
function randomIntInclusive(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}
function loadTierBands(prisma) {
    return __awaiter(this, void 0, void 0, function () {
        var rows;
        return __generator(this, function (_a) {
            switch (_a.label) {
                case 0: return [4 /*yield*/, prisma.rankThreshold.findMany({
                        orderBy: { minPoints: 'asc' },
                        select: { tier: true, minPoints: true, maxPoints: true },
                    })];
                case 1:
                    rows = _a.sent();
                    if (rows.length >= 4) {
                        return [2 /*return*/, rows.map(function (r) { return ({
                                tier: r.tier,
                                minPoints: r.minPoints,
                                maxPoints: r.maxPoints,
                            }); })];
                    }
                    if (rows.length > 0) {
                        console.log('⚠️  rank_thresholds incomplete; using default bands for random ranks.');
                    }
                    return [2 /*return*/, DEFAULT_TIER_BANDS];
            }
        });
    });
}
function randomRankState(bands) {
    var _a;
    if (bands.length === 0) {
        throw new Error('randomRankState: no tier bands');
    }
    var band = bands[Math.floor(Math.random() * bands.length)];
    var cap = (_a = band.maxPoints) !== null && _a !== void 0 ? _a : band.minPoints + 2500;
    var rankPointsTotal = randomIntInclusive(band.minPoints, Math.max(band.minPoints, cap));
    var rankPointsCompetitive = randomIntInclusive(0, rankPointsTotal);
    var rankPointsAdjustment = rankPointsTotal - rankPointsCompetitive;
    return {
        skillTier: band.tier,
        rankPointsTotal: rankPointsTotal,
        rankPointsCompetitive: rankPointsCompetitive,
        rankPointsAdjustment: rankPointsAdjustment,
    };
}
/** INTERMEDIATE / ADVANCED only (for +21..+40 batch). Falls back to defaults if DB bands omit them. */
function bandsIntermediateOrAdvanced(allBands) {
    var eligible = allBands.filter(function (b) { return b.tier === client_1.SkillTier.INTERMEDIATE || b.tier === client_1.SkillTier.ADVANCED; });
    if (eligible.length > 0) {
        return eligible;
    }
    return DEFAULT_TIER_BANDS.filter(function (b) { return b.tier === client_1.SkillTier.INTERMEDIATE || b.tier === client_1.SkillTier.ADVANCED; });
}
/** Gmail bases used by plus-alias seeding; active-regs seeder includes these + numeric aliases by default. */
exports.PLUS_ALIAS_SEED_BASE_EMAILS = [
    'engchris95@gmail.com',
    'profchydon@gmail.com',
];
/** First batch: +1..+20 — random skill tier from loaded bands. */
var ALIASES_FIRST_FROM = 1;
var ALIASES_FIRST_TO = 20;
/** Second batch: +21..+40 — INTERMEDIATE or ADVANCED only, 20 more per base. */
var ALIASES_SECOND_FROM = 21;
var ALIASES_SECOND_TO = 40;
function plusAliasEmail(baseEmail, n) {
    var normalized = baseEmail.trim().toLowerCase();
    var at = normalized.indexOf('@');
    if (at === -1) {
        throw new Error("Invalid email (missing @): ".concat(baseEmail));
    }
    var local = normalized.slice(0, at);
    var domain = normalized.slice(at + 1);
    return "".concat(local, "+").concat(n, "@").concat(domain);
}
/**
 * Creates up to 80 users per run (idempotent):
 * - +1..+20 per base: random tier from rank_thresholds (or defaults).
 * - +21..+40 per base: INTERMEDIATE or ADVANCED only.
 * Idempotent: skips emails that already exist (no updates).
 */
function seedPlusAliasUsers(prisma) {
    return __awaiter(this, void 0, void 0, function () {
        var password, passwordHash, tierBands, created, skipped, batches, _i, PLUS_ALIAS_SEED_BASE_EMAILS_1, base, prefix, _a, batches_1, batch, i, email, existing, rank;
        var _b;
        return __generator(this, function (_c) {
            switch (_c.label) {
                case 0:
                    console.log('🌱 Starting plus-alias test users seeder...');
                    password = process.env.SEED_PLUS_ALIAS_USERS_PASSWORD || 'TestUser123';
                    return [4 /*yield*/, bcrypt.hash(password, 12)];
                case 1:
                    passwordHash = _c.sent();
                    return [4 /*yield*/, loadTierBands(prisma)];
                case 2:
                    tierBands = _c.sent();
                    created = 0;
                    skipped = 0;
                    batches = [
                        {
                            from: ALIASES_FIRST_FROM,
                            to: ALIASES_FIRST_TO,
                            pickRank: function () { return randomRankState(tierBands); },
                        },
                        {
                            from: ALIASES_SECOND_FROM,
                            to: ALIASES_SECOND_TO,
                            pickRank: function () { return randomRankState(bandsIntermediateOrAdvanced(tierBands)); },
                        },
                    ];
                    _i = 0, PLUS_ALIAS_SEED_BASE_EMAILS_1 = exports.PLUS_ALIAS_SEED_BASE_EMAILS;
                    _c.label = 3;
                case 3:
                    if (!(_i < PLUS_ALIAS_SEED_BASE_EMAILS_1.length)) return [3 /*break*/, 11];
                    base = PLUS_ALIAS_SEED_BASE_EMAILS_1[_i];
                    prefix = (_b = base.split('@')[0]) !== null && _b !== void 0 ? _b : 'user';
                    _a = 0, batches_1 = batches;
                    _c.label = 4;
                case 4:
                    if (!(_a < batches_1.length)) return [3 /*break*/, 10];
                    batch = batches_1[_a];
                    i = batch.from;
                    _c.label = 5;
                case 5:
                    if (!(i <= batch.to)) return [3 /*break*/, 9];
                    email = plusAliasEmail(base, i);
                    return [4 /*yield*/, prisma.user.findUnique({
                            where: { email: email },
                            select: { id: true },
                        })];
                case 6:
                    existing = _c.sent();
                    if (existing) {
                        skipped++;
                        return [3 /*break*/, 8];
                    }
                    rank = batch.pickRank();
                    return [4 /*yield*/, prisma.user.create({
                            data: {
                                email: email,
                                password: passwordHash,
                                firstName: 'Test',
                                lastName: "".concat(prefix, " ").concat(i),
                                role: client_1.UserRole.USER,
                                emailVerified: true,
                                skillTier: rank.skillTier,
                                rankPointsTotal: rank.rankPointsTotal,
                                rankPointsCompetitive: rank.rankPointsCompetitive,
                                rankPointsAdjustment: rank.rankPointsAdjustment,
                                profile: {
                                    create: {
                                        displayName: "".concat(prefix, " ").concat(i),
                                    },
                                },
                            },
                        })];
                case 7:
                    _c.sent();
                    created++;
                    _c.label = 8;
                case 8:
                    i++;
                    return [3 /*break*/, 5];
                case 9:
                    _a++;
                    return [3 /*break*/, 4];
                case 10:
                    _i++;
                    return [3 /*break*/, 3];
                case 11:
                    console.log("\u2705 Plus-alias users: ".concat(created, " created, ").concat(skipped, " skipped (email already exists)."));
                    if (created > 0) {
                        console.log('   Password: SEED_PLUS_ALIAS_USERS_PASSWORD env or default TestUser123');
                    }
                    return [2 /*return*/];
            }
        });
    });
}
