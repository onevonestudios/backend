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
const rawDatabaseUrl = process.env.DATABASE_URL;
if (!rawDatabaseUrl) {
    console.error('DATABASE_URL is not set. Configure backend/.env or export DATABASE_URL.');
    process.exit(1);
}
const databaseUrl = rawDatabaseUrl;
const argv = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const singleTx = process.argv.includes('--single-transaction');
const fileArg = argv[0];
if (!fileArg) {
    console.error('Usage: npm run db:restore -- <path-to-snapshot.sql|.dump> [--single-transaction]');
    process.exit(1);
}
const filePath = (0, path_1.resolve)(process.cwd(), fileArg);
if (!(0, fs_1.existsSync)(filePath)) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
}
function run(cmd, args) {
    return new Promise((resolvePromise, reject) => {
        const child = (0, child_process_1.spawn)(cmd, args, {
            stdio: ['ignore', 'inherit', 'inherit'],
            env: process.env,
        });
        child.on('error', (err) => {
            if (err.code === 'ENOENT') {
                reject(new Error(`${cmd} not found. Install PostgreSQL client tools.`));
            }
            else {
                reject(err);
            }
        });
        child.on('close', (code) => {
            if (code === 0)
                resolvePromise();
            else
                reject(new Error(`${cmd} exited with code ${code}`));
        });
    });
}
async function main() {
    const lower = filePath.toLowerCase();
    if (lower.endsWith('.dump')) {
        await run('pg_restore', ['--dbname', databaseUrl, '--no-owner', filePath]);
    }
    else {
        const args = ['--dbname', databaseUrl, '-v', 'ON_ERROR_STOP=1'];
        if (singleTx)
            args.push('--single-transaction');
        args.push('--file', filePath);
        await run('psql', args);
    }
    console.log(`Restored: ${filePath}`);
}
main().catch((error) => {
    console.error(error);
    process.exit(1);
});
//# sourceMappingURL=db-restore.js.map