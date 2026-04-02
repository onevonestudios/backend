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
const client_1 = require("@prisma/client");
const admin_seeder_1 = require("./seeder/admin.seeder");
const division_seeder_1 = require("./seeder/division.seeder");
const game_versions_seeder_1 = require("./seeder/game-versions.seeder");
const rank_thresholds_seeder_1 = require("./seeder/rank-thresholds.seeder");
const plus_alias_users_seeder_1 = require("./seeder/plus-alias-users.seeder");
const dotenv = __importStar(require("dotenv"));
dotenv.config();
const prisma = new client_1.PrismaClient();
void (async () => {
    console.log('[seed-deploy-dev] starting...');
    let exitCode = 0;
    try {
        await (0, game_versions_seeder_1.seedGameVersions)(prisma);
        await (0, rank_thresholds_seeder_1.seedRankThresholds)(prisma);
        await (0, admin_seeder_1.seedAdmin)(prisma);
        await (0, division_seeder_1.seedDivisions)(prisma);
        await (0, plus_alias_users_seeder_1.seedPlusAliasUsers)(prisma);
        console.log('[seed-deploy-dev] finished OK');
    }
    catch (e) {
        console.error('❌ Deploy-dev seed failed:', e);
        exitCode = 1;
    }
    finally {
        await prisma.$disconnect();
    }
    process.exit(exitCode);
})();
//# sourceMappingURL=seed-deploy-dev.js.map