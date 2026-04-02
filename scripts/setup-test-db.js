"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const dotenv_1 = require("dotenv");
const fs_1 = require("fs");
const child_process_1 = require("child_process");
const path_1 = require("path");
const pg_1 = require("pg");
const envTest = (0, path_1.join)(__dirname, '../.env.test');
const envDefault = (0, path_1.join)(__dirname, '../.env');
if ((0, fs_1.existsSync)(envTest))
    (0, dotenv_1.config)({ path: envTest });
else if ((0, fs_1.existsSync)(envDefault))
    (0, dotenv_1.config)({ path: envDefault });
function getDbNameFromUrl(url) {
    const match = url.match(/\/\/([^/]+@)?[^/]+\/([^?]+)/);
    return match ? match[2] : 'onevone_test';
}
async function main() {
    const reset = process.argv.includes('--reset');
    const baseUrl = process.env.DATABASE_URL_TEST ||
        process.env.DATABASE_URL ||
        'postgresql://postgres:root@localhost:5433/onevone_test';
    const dbName = getDbNameFromUrl(baseUrl);
    const connectionUrl = baseUrl.replace(/\/[^/]+(\?.*)?$/, '/postgres$1');
    const client = new pg_1.Client({ connectionString: connectionUrl });
    try {
        await client.connect();
        const { rows } = await client.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [dbName]);
        if (rows.length > 0) {
            if (reset) {
                await client.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [dbName]);
                await client.query(`DROP DATABASE "${dbName}"`);
                console.log(`Dropped database "${dbName}".`);
                await client.query(`CREATE DATABASE "${dbName}"`);
                console.log(`Created database "${dbName}".`);
            }
            else {
                console.log(`Database "${dbName}" already exists.`);
            }
        }
        else {
            await client.query(`CREATE DATABASE "${dbName}"`);
            console.log(`Created database "${dbName}".`);
        }
    }
    catch (err) {
        console.error('Failed to create test database:', err);
        process.exit(1);
    }
    finally {
        await client.end();
    }
    console.log('Running migrations...');
    (0, child_process_1.execSync)('npx prisma migrate deploy', {
        stdio: 'inherit',
        env: { ...process.env, DATABASE_URL: baseUrl },
    });
}
main();
//# sourceMappingURL=setup-test-db.js.map