"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const node_path_1 = __importDefault(require("node:path"));
const config_1 = require("prisma/config");
const root = process.cwd();
exports.default = (0, config_1.defineConfig)({
    schema: node_path_1.default.join(root, "prisma", "schema.prisma"),
    migrations: {
        path: node_path_1.default.join(root, "prisma", "migrations"),
        seed: "ts-node prisma/seed.ts",
    },
    datasource: {
        url: process.env["DATABASE_URL"],
    },
});
//# sourceMappingURL=prisma.config.js.map