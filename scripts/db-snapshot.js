"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const child_process_1 = require("child_process");
const dotenv_1 = require("dotenv");
const fs_1 = require("fs");
const path_1 = require("path");
const backendRoot = (0, path_1.join)(__dirname, '..');
const envPath = (0, path_1.join)(backendRoot, '.env');
if ((0, fs_1.existsSync)(envPath))
    (0, dotenv_1.config)({ path: envPath });
function filterBenignPgDumpStderr(raw) {
    const lines = raw.split(/\r?\n/);
    const drop = new Set([
        'pg_dump: warning: there are circular foreign-key constraints on this table:',
        'pg_dump: detail: champions_league_matches',
        'pg_dump: hint: You might not be able to restore the dump without using --disable-triggers or temporarily dropping the constraints.',
        'pg_dump: hint: Consider using a full dump instead of a --data-only dump to avoid this problem.',
    ]);
    const kept = lines.filter((line) => line.length > 0 && !drop.has(line.trimEnd()));
    return kept.join('\n').trimEnd();
}
function runPgDump(args) {
    return new Promise((resolve, reject) => {
        const stderrChunks = [];
        const child = (0, child_process_1.spawn)('pg_dump', args, {
            stdio: ['ignore', 'inherit', 'pipe'],
            env: process.env,
        });
        child.stderr?.on('data', (chunk) => stderrChunks.push(chunk));
        child.on('error', (err) => {
            if (err.code === 'ENOENT') {
                reject(new Error('pg_dump not found. Install PostgreSQL client tools (e.g. brew install libpq && brew link --force libpq).'));
            }
            else {
                reject(err);
            }
        });
        child.on('close', (code) => {
            const stderr = Buffer.concat(stderrChunks).toString('utf8');
            const filtered = filterBenignPgDumpStderr(stderr);
            if (code === 0) {
                if (filtered.length > 0) {
                    console.error(filtered);
                }
                resolve();
            }
            else {
                reject(new Error(`pg_dump exited with code ${code}${stderr ? `\n${stderr}` : ''}`));
            }
        });
    });
}
async function main() {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
        console.error('DATABASE_URL is not set. Configure backend/.env or export DATABASE_URL.');
        process.exit(1);
    }
    const includeSchema = process.argv.includes('--schema');
    const useCustom = process.argv.includes('--custom');
    const useClean = includeSchema &&
        process.argv.includes('--clean') &&
        !useCustom;
    const columnInserts = process.argv.includes('--column-inserts') && !useCustom;
    if (process.argv.includes('--column-inserts') && useCustom) {
        console.error('--column-inserts is only valid for plain SQL (omit --custom).');
        process.exit(1);
    }
    const outDir = (0, path_1.join)(backendRoot, 'db', 'snapshots');
    (0, fs_1.mkdirSync)(outDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const ext = useCustom ? 'dump' : 'sql';
    const prefix = includeSchema ? 'db-snapshot' : 'db-data-snapshot';
    const outfile = (0, path_1.join)(outDir, `${prefix}-${stamp}.${ext}`);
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
    }
    else if (useClean) {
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
//# sourceMappingURL=db-snapshot.js.map