#!/usr/bin/env node
/**
 * Launcher so `bun run prisma:seed:deploy-dev` works: Bun's script runner can
 * mishandle scripts whose command starts with `bun ...` (same binary).
 */
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '..');
const seedFile = path.join(__dirname, 'seed-deploy-dev.ts');

const r = spawnSync('bun', [seedFile], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});

process.exit(r.status === null ? 1 : r.status);
