/**
 * Creates the canonical TEMPLATE test database (if missing) and runs migrations.
 *
 *   bun run db:test:setup         # idempotent: creates + migrates if needed
 *   bun run db:test:reset         # drops, recreates, and migrates
 *
 * Loads `.env.test` (or `.env`) and uses `DATABASE_URL` from it.
 *
 * The e2e suite isolates workers by cloning this template into per-worker
 * databases (`<template>_w1`, `<template>_w2`, …) at `globalSetup` time — see
 * `test/global-setup.ts`. Override the worker count with `TEST_WORKER_COUNT=N`
 * (also drives `maxWorkers` in `test/jest-e2e.config.cjs`).
 */
import { config } from 'dotenv';
import { existsSync } from 'fs';
import { execSync } from 'child_process';
import { join } from 'path';
import { Client } from 'pg';

// Load .env.test first, fallback to .env
const envTest = join(__dirname, '../.env.test');
const envDefault = join(__dirname, '../.env');
// Match test/setup-env.ts: .env values must win over inherited shell (e.g. dev DATABASE_URL).
if (existsSync(envTest)) config({ path: envTest, override: true });
else if (existsSync(envDefault)) config({ path: envDefault, override: true });

function getDbNameFromUrl(url: string): string {
  const match = url.match(/\/\/([^/]+@)?[^/]+\/([^?]+)/);
  return match ? match[2] : 'onevone_test';
}

async function main() {
  const reset = process.argv.includes('--reset');
  const baseUrl =
    process.env.DATABASE_URL_TEST ||
    process.env.DATABASE_URL ||
    'postgresql://postgres:root@localhost:5433/onevone_test';
  console.log('baseUrl', baseUrl);
  const dbName = getDbNameFromUrl(baseUrl);
  const connectionUrl = baseUrl.replace(/\/[^/]+(\?.*)?$/, '/postgres$1');

  const client = new Client({ connectionString: connectionUrl });

  try {
    await client.connect();

    const { rows } = await client.query(
      `SELECT 1 FROM pg_database WHERE datname = $1`,
      [dbName]
    );

    if (rows.length > 0) {
      if (reset) {
        await client.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [dbName]);
        await client.query(`DROP DATABASE "${dbName}"`);
        console.log(`Dropped database "${dbName}".`);
        await client.query(`CREATE DATABASE "${dbName}"`);
        console.log(`Created database "${dbName}".`);
      } else {
        console.log(`Database "${dbName}" already exists.`);
      }
    } else {
      await client.query(`CREATE DATABASE "${dbName}"`);
      console.log(`Created database "${dbName}".`);
    }
  } catch (err) {
    console.error('Failed to create test database:', err);
    process.exit(1);
  } finally {
    await client.end();
  }

  // Run migrations against the test DB (DATABASE_URL already set from .env.test)
  console.log('Running migrations...');
  execSync('npx prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: baseUrl },
  });
}

main();
