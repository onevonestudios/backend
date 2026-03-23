/**
 * Dumps the database using pg_dump.
 *
 * Run from backend: npm run db:snapshot
 *
 * Default is **data only** (no CREATE TABLE, etc.). Restore against a DB that
 * already matches your current Prisma migrations; new columns should be
 * nullable or have defaults, or restore will fail for those tables.
 *
 * Options:
 *   --schema          Include schema + data (full dump; breaks across additive migrations)
 *   --custom          Custom format (.dump) for pg_restore instead of plain .sql
 *   --clean           With --schema + plain SQL: DROP before CREATE
 *   --column-inserts  Plain SQL only: INSERTs with column lists (larger/slower; max portability)
 */
import { spawn } from 'child_process';
import { config } from 'dotenv';
import { existsSync, mkdirSync } from 'fs';
import { join } from 'path';

const backendRoot = join(__dirname, '..');
const envPath = join(backendRoot, '.env');
if (existsSync(envPath)) config({ path: envPath });

function runPgDump(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('pg_dump', args, {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: process.env,
    });
    child.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(
          new Error(
            'pg_dump not found. Install PostgreSQL client tools (e.g. brew install libpq && brew link --force libpq).',
          ),
        );
      } else {
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`pg_dump exited with code ${code}`));
    });
  });
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error(
      'DATABASE_URL is not set. Configure backend/.env or export DATABASE_URL.',
    );
    process.exit(1);
  }

  const includeSchema = process.argv.includes('--schema');
  const useCustom = process.argv.includes('--custom');
  const useClean =
    includeSchema &&
    process.argv.includes('--clean') &&
    !useCustom;
  const columnInserts =
    process.argv.includes('--column-inserts') && !useCustom;

  if (process.argv.includes('--column-inserts') && useCustom) {
    console.error('--column-inserts is only valid for plain SQL (omit --custom).');
    process.exit(1);
  }

  const outDir = join(backendRoot, 'db', 'snapshots');
  mkdirSync(outDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const ext = useCustom ? 'dump' : 'sql';
  const prefix = includeSchema ? 'db-snapshot' : 'db-data-snapshot';
  const outfile = join(outDir, `${prefix}-${stamp}.${ext}`);

  const args = [
    `--dbname=${databaseUrl}`,
    '--no-owner',
    '--no-acl',
    '--file',
    outfile,
  ];

  if (!includeSchema) {
    args.push('--data-only');
  }
  if (useCustom) {
    args.unshift('--format=custom');
  } else if (useClean) {
    args.push('--clean', '--if-exists');
  }
  if (columnInserts) {
    args.push('--column-inserts');
  }

  await runPgDump(args);
  console.log(`Snapshot written: ${outfile}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
