/**
 * E2E Jest config with explicit backend root + node_modules paths so resolution works
 * under Bun, pnpm, and CI (e.g. /var/www/backend) where rootDir=test alone breaks
 * hoisted @nestjs/* packages (Cannot find module '@nestjs/websockets').
 */
const path = require('path');

const backendRoot = path.resolve(__dirname, '..');
const nodeModules = path.join(backendRoot, 'node_modules');

/** Resolve Nest websocket package entry from backend node_modules (Bun-safe). */
function resolveNestWebSockets() {
  try {
    return require.resolve('@nestjs/websockets', { paths: [backendRoot] });
  } catch {
    return path.join(nodeModules, '@nestjs', 'websockets', 'dist', 'index.js');
  }
}

module.exports = {
  rootDir: backendRoot,
  roots: [backendRoot],
  moduleFileExtensions: ['js', 'json', 'ts'],
  testEnvironment: 'node',
  testMatch: [path.join(backendRoot, 'test', '**', '*.e2e-spec.ts')],
  setupFiles: [path.join(backendRoot, 'test', 'setup-env.ts')],
  maxWorkers: 1,
  testTimeout: 30000,
  moduleDirectories: [nodeModules, 'node_modules'],
  moduleNameMapper: {
    '^@nestjs/websockets$': resolveNestWebSockets(),
    '^tesseract\\.js$': path.join(backendRoot, 'test', 'mocks', 'tesseract.js'),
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
