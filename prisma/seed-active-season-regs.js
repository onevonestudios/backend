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
require("./load-env-for-seeds");
const client_1 = require("@prisma/client");
const active_season_registrations_seeder_1 = require("./seeder/active-season-registrations.seeder");
const rank_thresholds_seeder_1 = require("./seeder/rank-thresholds.seeder");
const prisma = new client_1.PrismaClient();
(async () => {
    await (0, rank_thresholds_seeder_1.seedRankThresholds)(prisma);
    await (0, active_season_registrations_seeder_1.seedActiveSeasonRegistrations)(prisma);
})()
    .catch((e) => {
    console.error('❌ Active season registrations seed failed:', e);
    process.exit(1);
})
    .finally(async () => {
    console.log('🌱 Active season registrations seed completed.');
    await prisma.$disconnect();
});
//# sourceMappingURL=seed-active-season-regs.js.map