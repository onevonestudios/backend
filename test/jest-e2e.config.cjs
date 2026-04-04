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
 * Entry file for @nestjs/websockets (flat layout: index.js at package root; no dist/).
 * Only used when require.resolve fails during config load (some CI/Bun layouts).
 */
function resolveNestWebSockets() {
  try {
    return require.resolve('@nestjs/websockets', { paths: [backendRoot] });
  } catch {
    const rootIndex = path.join(nodeModules, '@nestjs', 'websockets', 'index.js');
    const distIndex = path.join(nodeModules, '@nestjs', 'websockets', 'dist', 'index.js');
    if (fs.existsSync(rootIndex)) return rootIndex;
    if (fs.existsSync(distIndex)) return distIndex;
    throw new Error(
      `E2E Jest: @nestjs/websockets not found under ${nodeModules}. Run install in backend root.`,
    );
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
