import * as fs from 'fs';
import * as path from 'path';

const backendRoot = path.resolve(__dirname, '../..');

describe('backend Docker image constraints', () => {
  const dockerfile = fs.readFileSync(path.join(backendRoot, 'Dockerfile'), 'utf8');
  const dockerignore = fs.readFileSync(
    path.join(backendRoot, '.dockerignore'),
    'utf8',
  );

  it('does not apk-install ffmpeg (OpenEXR / codec tree fills small Docker disks)', () => {
    const instructions = dockerfile
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    expect(instructions).not.toMatch(/apk\s+add[\s\S]*ffmpeg/);
  });

  it('uses a static ffmpeg binary for VOD frame extraction', () => {
    expect(dockerfile).toMatch(/static-ffmpeg/);
    expect(dockerfile).toMatch(/FFMPEG_PATH=\/usr\/local\/bin\/ffmpeg/);
  });

  it('installs production-only dependencies in the runtime image', () => {
    expect(dockerfile).toMatch(/bun install --production --frozen-lockfile/);
  });

  it('excludes bulky local artifacts from the build context', () => {
    expect(dockerignore).toMatch(/^node_modules$/m);
    expect(dockerignore).toMatch(/^dist$/m);
    expect(dockerignore).toMatch(/^coverage$/m);
    expect(dockerignore).toMatch(/^uploads$/m);
    expect(dockerignore).toMatch(/^eng\.traineddata$/m);
  });
});
