/**
 * E2E Jest config with explicit backend root + node_modules paths so resolution works
 * under Bun, pnpm, and CI (e.g. /var/www/backend) where rootDir=test alone breaks
 * hoisted @nestjs/* packages (Cannot find module '@nestjs/websockets').
 */
const fs = require('fs');
const path = require('path');

const backendRoot = path.resolve(__dirname, '..');
const nodeModules = path.join(backendRoot, 'node_modules');

/**
 * Bun isolated installs: packages live under node_modules/.bun/@scope+pkg@ver/...
 * (symlinks at top level). If .bun is missing on the server, symlinks are dead —
 * scan the store when the hoisted path does not exist.
 */
function findNestWebSocketsInBunStore() {
  const bunRoot = path.join(nodeModules, '.bun');
  if (!fs.existsSync(bunRoot)) return null;
  let dirs;
  try {
    dirs = fs.readdirSync(bunRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const d of dirs) {
    if (!d.isDirectory() || !d.name.startsWith('@nestjs+websockets@')) continue;
    const base = path.join(bunRoot, d.name, 'node_modules', '@nestjs', 'websockets');
    const rootIndex = path.join(base, 'index.js');
    if (fs.existsSync(rootIndex)) return rootIndex;
    const distIndex = path.join(base, 'dist', 'index.js');
    if (fs.existsSync(distIndex)) return distIndex;
  }
  return null;
}

/**
 * Entry file for @nestjs/websockets (flat layout: index.js at package root).
 */
function resolveNestWebSockets() {
  try {
    return require.resolve('@nestjs/websockets', { paths: [backendRoot] });
  } catch {
    const rootIndex = path.join(nodeModules, '@nestjs', 'websockets', 'index.js');
    const distIndex = path.join(nodeModules, '@nestjs', 'websockets', 'dist', 'index.js');
    if (fs.existsSync(rootIndex)) return rootIndex;
    if (fs.existsSync(distIndex)) return distIndex;
    const fromBun = findNestWebSocketsInBunStore();
    if (fromBun) return fromBun;
    throw new Error(
      `E2E Jest: @nestjs/websockets not found under ${nodeModules}. ` +
        `Run "bun install" in the backend root. If you use isolated installs, include node_modules/.bun in deploy, or set linker = "hoisted" in bunfig.toml.`,
    );
  }
}

/**
 * Worker count is resolved here so jest, globalSetup, and per-worker setup
 * agree on the same N. Override at the call site with TEST_WORKER_COUNT=N.
 */
const WORKER_COUNT = (() => {
  const raw = process.env.TEST_WORKER_COUNT;
  if (!raw) return 4;
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return 4;
  return Math.min(n, 16);
})();
process.env.TEST_WORKER_COUNT = String(WORKER_COUNT);

module.exports = {
  rootDir: backendRoot,
  roots: [backendRoot],
  moduleFileExtensions: ['js', 'json', 'ts'],
  testEnvironment: 'node',
  testMatch: [path.join(backendRoot, 'test', '**', '*.e2e-spec.ts')],
  setupFiles: [path.join(backendRoot, 'test', 'setup-env.ts')],
  globalSetup: path.join(backendRoot, 'test', 'global-setup.ts'),
  // Per-worker Postgres database isolation is provided by global-setup.ts +
  // setup-env.ts (DATABASE_URL is rewritten to <template>_w<workerId>). Keep
  // maxWorkers in sync with TEST_WORKER_COUNT.
  maxWorkers: WORKER_COUNT,
  testTimeout: 30000,
  moduleDirectories: [nodeModules, 'node_modules'],
  moduleNameMapper: {
    '^@nestjs/websockets$': resolveNestWebSockets(),
    '^tesseract\\.js$': path.join(backendRoot, 'test', 'mocks', 'tesseract.js'),
    '^@anthropic-ai/sdk$': path.join(backendRoot, 'test', 'mocks', 'anthropic-sdk.js'),
  },
  transform: {
    '^.+\\.(t|j)s$': [
      'ts-jest',
      {
        tsconfig: path.join(backendRoot, 'tsconfig.json'),
      },
    ],
  },
};
