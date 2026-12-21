import { accessSync, constants } from 'node:fs';

export function resolveFfmpegBinary(
  configured: string,
  exists = (path: string) => {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
) {
  const wanted = configured.trim() || 'ffmpeg';
  if (!wanted.includes('/') && wanted !== '.') return wanted;
  if (exists(wanted)) return wanted;
  if (exists('/usr/local/bin/ffmpeg')) return '/usr/local/bin/ffmpeg';
  return 'ffmpeg';
}

export function ffmpegHttpInputArgs(url: string) {
  if (!/^https?:\/\//i.test(url)) return [];
  const args = [
    '-user_agent',
    'Mozilla/5.0 (compatible; onevone-vod/1.0)',
  ];
  if (/ttvnw\.net|twitch\.tv/i.test(url)) {
    args.push('-headers', 'Referer: https://www.twitch.tv/\r\n');
  }
  return args;
}

export function ffmpegPngFrameArgs(url: string, offsetSec: number, seekAfterInput: boolean) {
  const net = ffmpegHttpInputArgs(url);
  const seek = ['-ss', String(Math.max(0, offsetSec))];
  const out = ['-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-'];
  return seekAfterInput
    ? [...net, '-i', url, ...seek, ...out]
    : [...net, ...seek, '-i', url, ...out];
}
