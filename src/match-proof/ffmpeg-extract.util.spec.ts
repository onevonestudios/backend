import {
  ffmpegHttpInputArgs,
  ffmpegPngFrameArgs,
  resolveFfmpegBinary,
} from './ffmpeg-extract.util';

describe('resolveFfmpegBinary', () => {
  it('keeps a PATH binary and falls back from a missing absolute path', () => {
    expect(resolveFfmpegBinary('ffmpeg', () => false)).toBe('ffmpeg');
    expect(
      resolveFfmpegBinary('/opt/homebrew/bin/ffmpeg', (path) => path === '/usr/local/bin/ffmpeg'),
    ).toBe('/usr/local/bin/ffmpeg');
    expect(resolveFfmpegBinary('/usr/local/bin/ffmpeg', (path) => path === '/usr/local/bin/ffmpeg')).toBe(
      '/usr/local/bin/ffmpeg',
    );
  });
});

describe('ffmpeg frame args', () => {
  it('adds a browser user-agent and Twitch referer before the HLS input', () => {
    const url = 'https://usher.ttvnw.net/vod/v2/1.m3u8?nauth=x';
    expect(ffmpegHttpInputArgs(url)).toEqual([
      '-user_agent',
      'Mozilla/5.0 (compatible; onevone-vod/1.0)',
      '-headers',
      'Referer: https://www.twitch.tv/\r\n',
    ]);
    expect(ffmpegPngFrameArgs(url, 12, false).join(' ')).toContain('-ss 12 -i');
    expect(ffmpegPngFrameArgs(url, 12, true).join(' ')).toContain('-i https://usher.ttvnw.net');
    expect(ffmpegPngFrameArgs('/tmp/local.mp4', 3, false)).toEqual([
      '-ss',
      '3',
      '-i',
      '/tmp/local.mp4',
      '-frames:v',
      '1',
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      '-',
    ]);
  });
});
