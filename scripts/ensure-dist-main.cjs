/**
 * Fails fast with a clear message when running production start without a prior build.
 */
const fs = require('fs');
const path = require('path');

const mainJs = path.join(__dirname, '..', 'dist', 'main.js');
if (!fs.existsSync(mainJs)) {
  console.error(
    'Missing dist/main.js — run a production build first:\n  npm run build\n',
  );
  process.exit(1);
}
