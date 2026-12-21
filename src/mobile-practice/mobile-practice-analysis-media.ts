import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

// Linux worker only. No unsandboxed fallback, network, writable mount, other
// recordings, inherited credentials or temporary frame files.
async function decode(path: string, second?: number) {
  const probe = second === undefined;
  const bin = probe ? '/usr/bin/ffprobe' : '/usr/bin/ffmpeg';
  const { stdout } = await run(
    '/usr/bin/prlimit',
    [
      '--as=1073741824',
      '--cpu=4',
      '--',
      '/usr/bin/bwrap',
      '--unshare-all',
      '--die-with-parent',
      '--new-session',
      '--clearenv',
      '--ro-bind',
      '/usr/lib',
      '/usr/lib',
      '--symlink',
      'usr/lib',
      '/lib',
      '--ro-bind-try',
      '/lib64',
      '/lib64',
      '--ro-bind',
      bin,
      bin,
      '--ro-bind',
      path,
      '/input',
      '--setenv',
      'OPENBLAS_NUM_THREADS',
      '1',
      '--',
      bin,
      '-v',
      'error',
      '-max_alloc',
      '67108864',
      ...(probe ? [] : ['-nostdin', '-xerror', '-ss', String(second)]),
      '-protocol_whitelist',
      'file',
      '-f',
      'mov',
      '-enable_drefs',
      '0',
      '-use_absolute_path',
      '0',
      '-threads',
      '1',
      '-max_pixels',
      '9000000',
      '-i',
      '/input',
      ...(probe
        ? [
            '-select_streams',
            'V:0',
            '-show_entries',
            'stream=duration',
            '-of',
            'csv=p=0',
          ]
        : [
            '-map',
            '0:V:0',
            '-an',
            '-sn',
            '-dn',
            '-frames:v',
            '1',
            '-filter_threads',
            '1',
            '-vf',
            'scale=1280:1280:force_original_aspect_ratio=decrease',
            '-threads',
            '1',
            '-c:v',
            'mjpeg',
            '-f',
            'image2pipe',
            'pipe:1',
          ]),
    ],
    {
      env: {},
      cwd: '/',
      encoding: 'buffer',
      timeout: 5000,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
    },
  );
  if (!stdout.length) throw new Error('EMPTY_SAMPLE');
  return stdout;
}

export async function samplePractice(path: string, bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes < 16 || bytes > 512 * 1024 ** 2)
    throw new Error('INVALID_SIZE');
  const duration = Number((await decode(path)).toString().trim());
  if (!Number.isFinite(duration) || duration < 60 || duration > 1800)
    throw new Error('INVALID_DURATION');
  const offsets = [
    ...new Set([
      0,
      2,
      5,
      10,
      15,
      20,
      ...[0.1, 0.16, 0.24, 0.35, 0.5, 0.65, 0.8, 0.9].map((p) =>
        Math.floor(p * duration),
      ),
      Math.floor(duration - 5),
      Math.floor(duration - 1),
    ]),
  ].sort((a, b) => a - b);
  const frames: Buffer[] = [];
  for (const second of offsets) frames.push(await decode(path, second));
  return { frames, offsets, duration };
}
