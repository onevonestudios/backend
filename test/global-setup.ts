/**
 * Jest globalSetup for the e2e suite.
 *
 * Runs ONCE per `jest` invocation, before any worker starts. We use it to set up
 * one isolated Postgres database per Jest worker so the suite can safely run
 * with `maxWorkers > 1` without tests stepping on each other's truncates.
 *
 * Strategy
 * --------
 *   * `bun run db:test:setup` (or the equivalent CI step) is responsible for
 *     creating and migrating a canonical TEMPLATE database (default name:
 *     `onevone_test`). That step is fast on a warm machine but expensive when
 *     migrations change, so we keep it explicit.
 *   * On every test run, this globalSetup drops + recreates `<template>_w<i>`
 *     databases (where `i = 1..N`) using `CREATE DATABASE … TEMPLATE …`. Postgres
 *     implements that as a file-level copy of the template DB, so each clone
 *     takes ~50–200 ms — far cheaper than running migrations N times.
 *   * `test/setup-env.ts` runs per-worker (Jest sets `JEST_WORKER_ID`) and
 *     rewrites `DATABASE_URL` to point at the matching `<template>_w<id>` DB.
 *
 * Worker count is `process.env.TEST_WORKER_COUNT` (defaults to `4`). Keep it
 * in sync with `maxWorkers` in `test/jest-e2e.config.cjs`.
 */
import { config as loadEnv } from 'dotenv';
import { existsSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';

function loadDotEnv() {
  const envTest = join(__dirname, '..', '.env.test');
  const envDefault = join(__dirname, '..', '.env');
  if (existsSync(envTest)) {
    loadEnv({ path: envTest, override: true });
  } else if (existsSync(envDefault)) {
    loadEnv({ path: envDefault, override: true });
  }
}

function parseDbName(url: string): string {
  const m = url.match(/\/\/([^/]+@)?[^/]+\/([^?]+)/);
  if (!m) {
    throw new Error(`Could not parse database name from DATABASE_URL: ${url}`);
  }
  return m[2];
}

function adminUrl(url: string): string {
  // Replace the path-final database name with `postgres` (admin DB), preserving query string.
  return url.replace(/\/[^/]+(\?.*)?$/, '/postgres$1');
}

function workerDbName(template: string, workerId: number): string {
  return `${template}_w${workerId}`;
}

export function getWorkerCount(): number {
  const raw = process.env.TEST_WORKER_COUNT;
  if (!raw) return 4;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return 4;
  return Math.min(n, 16);
}

async function recreateWorkerDb(
  client: Client,
  templateDb: string,
  workerDb: string,
): Promise<void> {
  // Terminate any lingering connections to either DB so DROP / TEMPLATE clone succeeds.
  await client.query(
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
     WHERE pid <> pg_backend_pid() AND datname IN ($1, $2)`,
    [workerDb, templateDb],
  );
  await client.query(`DROP DATABASE IF EXISTS "${workerDb}"`);
  await client.query(`CREATE DATABASE "${workerDb}" TEMPLATE "${templateDb}"`);
}

export default async function globalSetup(): Promise<void> {
  loadDotEnv();

  const baseUrl =
    process.env.DATABASE_URL_TEST ||
    process.env.DATABASE_URL ||
    'postgresql://postgres:root@localhost:5433/onevone_test';

  const templateDb = parseDbName(baseUrl);
  const workerCount = getWorkerCount();

  // Stash the resolved values so per-worker setup-env.ts can rewrite consistently.
  process.env.TEST_DB_TEMPLATE = templateDb;
  process.env.TEST_DB_BASE_URL = baseUrl;
  process.env.TEST_WORKER_COUNT = String(workerCount);

  const admin = new Client({ connectionString: adminUrl(baseUrl) });
  await admin.connect();

  try {
    // Confirm the template exists (`bun run db:test:setup` should have created it).
    const { rows } = await admin.query(
      `SELECT 1 FROM pg_database WHERE datname = $1`,
      [templateDb],
    );
    if (rows.length === 0) {
      throw new Error(
        `Template database "${templateDb}" not found. Run "bun run db:test:setup" first.`,
      );
    }

    for (let i = 1; i <= workerCount; i++) {
      const workerDb = workerDbName(templateDb, i);
      // eslint-disable-next-line no-console
      console.log(`[e2e:globalSetup] Cloning ${templateDb} -> ${workerDb}`);
      await recreateWorkerDb(admin, templateDb, workerDb);
    }
  } finally {
    await admin.end();
  }
}
