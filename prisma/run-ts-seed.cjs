'use strict';

/**
 * Runs a TypeScript seed file under ts-node with TS_NODE_PREFER_TS_EXTENSIONS=1.
 * Used by `prisma db seed` (no shell → Unix `VAR=value cmd` breaks) and for
 * cross-platform npm scripts (Windows CMD does not support that syntax).
 */
const path = require('path');

const script = process.argv[2];
if (!script) {
  console.error('Usage: node prisma/run-ts-seed.cjs <file.ts>');
  process.exit(1);
}

process.env.TS_NODE_PREFER_TS_EXTENSIONS = '1';
require('ts-node/register');
require(path.join(__dirname, script));
