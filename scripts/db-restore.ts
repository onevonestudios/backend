/**
 * Restores a pg_dump snapshot into the database from DATABASE_URL (backend/.env).
 *
 * Run from backend:
 *   npm run db:restore -- db/snapshots/db-data-snapshot-....sql
 *   npm run db:restore -- db/snapshots/db-snapshot-....dump
 *
 * Plain .sql: uses psql. Custom .dump: uses pg_restore.
 *
 * Options:
 *   --single-transaction   Wrap plain SQL in one transaction (-1)
 */
import { spawn } from 'child_process';
import { config } from 'dotenv';
import { existsSync } from 'fs';
import { join, resolve } from 'path';

const backendRoot = join(__dirname, '..');
const envPath = join(backendRoot, '.env');
if (existsSync(envPath)) config({ path: envPath });

const rawDatabaseUrl = process.env.DATABASE_URL;
if (!rawDatabaseUrl) {
  console.error(
    'DATABASE_URL is not set. Configure backend/.env or export DATABASE_URL.',
  );
  process.exit(1);
}
const databaseUrl: string = rawDatabaseUrl;

const argv = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const singleTx = process.argv.includes('--single-transaction');

const fileArg = argv[0];
if (!fileArg) {
  console.error(
    'Usage: npm run db:restore -- <path-to-snapshot.sql|.dump> [--single-transaction]',
  );
  process.exit(1);
}

const filePath = resolve(process.cwd(), fileArg);
if (!existsSync(filePath)) {
  console.error(`File not found: ${filePath}`);
  process.exit(1);
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: process.env,
    });
    child.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error(`${cmd} not found. Install PostgreSQL client tools.`));
      } else {
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${cmd} exited with code ${code}`));
    });
  });
}

async function main() {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.dump')) {
    await run('pg_restore', ['--dbname', databaseUrl, '--no-owner', filePath]);
  } else {
    const args: string[] = ['--dbname', databaseUrl, '-v', 'ON_ERROR_STOP=1'];
    if (singleTx) args.push('--single-transaction');
    args.push('--file', filePath);
    await run('psql', args);
  }
  console.log(`Restored: ${filePath}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
