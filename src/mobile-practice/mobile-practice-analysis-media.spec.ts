import { execFile } from 'node:child_process';
import { samplePractice } from './mobile-practice-analysis-media';

jest.mock('node:child_process', () => ({ execFile: jest.fn() }));

function decoder(duration: string) {
  const run = execFile as unknown as jest.Mock;
  run.mockReset().mockImplementation((_file, args, _options, done) => {
    const probe = args.includes('/usr/bin/ffprobe');
    done(null, { stdout: Buffer.from(probe ? duration : 'frame') });
  });
  return run;
}

it('isolates the probe and every sample, covering challenge through full time', async () => {
  const run = decoder('300.00');
  const sample = await samplePractice('/private/one.video', 100);
  expect(sample.offsets.slice(0, 4)).toEqual([0, 2, 5, 10]);
  expect(sample.offsets.at(-1)).toBe(299);
  expect(sample.frames).toHaveLength(16);
  expect(run).toHaveBeenCalledTimes(17);
  for (const [file, args, options] of run.mock.calls) {
    expect(file).toBe('/usr/bin/prlimit');
    expect(args).toEqual(expect.arrayContaining([
      '/usr/bin/bwrap', '--unshare-all', '--die-with-parent', '--clearenv',
    ]));
    expect(args.join(' ')).toContain('--ro-bind /private/one.video /input');
    expect(args.join(' ')).toContain('-protocol_whitelist file -f mov -enable_drefs 0');
    expect(options).toMatchObject({
      timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 1048576, env: {},
    });
  }
});

it.each(['NaN', '0', '1801'])('stops before sampling invalid duration %s', async duration => {
  const run = decoder(duration);
  await expect(samplePractice('/private/one.video', 100)).rejects.toThrow('INVALID_DURATION');
  expect(run).toHaveBeenCalledTimes(1);
});
