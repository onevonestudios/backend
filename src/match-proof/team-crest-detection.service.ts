import { Injectable, Logger } from '@nestjs/common';
import sharp from 'sharp';
import * as fs from 'fs/promises';
import * as path from 'path';
import { ConfigService } from '../config/config.service';

export interface CrestMatchSide {
  side: 'left' | 'right';
  clubKey: string;
  hammingDistance: number;
}

const MAX_HASH_DISTANCE = 14;

function averageHashGrey8x8(grey: Buffer): bigint {
  let sum = 0;
  for (let i = 0; i < 64; i++) sum += grey[i] ?? 0;
  const mean = sum / 64;
  let bits = 0n;
  for (let i = 0; i < 64; i++) {
    if ((grey[i] ?? 0) >= mean) bits |= 1n << BigInt(i);
  }
  return bits;
}

function hamming64(a: bigint, b: bigint): number {
  let x = a ^ b;
  let c = 0;
  while (x > 0n) {
    c += Number(x & 1n);
    x >>= 1n;
  }
  return c;
}

@Injectable()
export class TeamCrestDetectionService {
  private readonly logger = new Logger(TeamCrestDetectionService.name);
  private library: Map<string, bigint> | null = null;
  private libraryPathLoaded: string | null = null;

  constructor(private readonly configService: ConfigService) {}

  private async loadLibrary(): Promise<Map<string, bigint>> {
    const dir = this.configService.get('CLUB_BADGE_LIBRARY_PATH');
    if (!dir || typeof dir !== 'string' || dir.trim() === '') {
      return new Map();
    }
    const trimmed = dir.trim();
    if (this.library && this.libraryPathLoaded === trimmed) {
      return this.library;
    }
    const map = new Map<string, bigint>();
    try {
      const names = await fs.readdir(trimmed);
      for (const n of names) {
        if (!/\.(png|webp|jpg|jpeg)$/i.test(n)) continue;
        const key = path.basename(n, path.extname(n)).toLowerCase();
        const buf = await fs.readFile(path.join(trimmed, n));
        const grey = await sharp(buf)
          .resize(8, 8, { fit: 'fill' })
          .greyscale()
          .raw()
          .toBuffer();
        if (grey.length >= 64) {
          map.set(key, averageHashGrey8x8(grey.subarray(0, 64)));
        }
      }
    } catch (e) {
      this.logger.warn(
        `CLUB_BADGE_LIBRARY_PATH unreadable (${trimmed}): ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    this.library = map;
    this.libraryPathLoaded = trimmed;
    return map;
  }

  /**
   * Match left/right crest crops against optional on-disk badge library (filename stem = club slug).
   */
  async matchCrestsInFrame(frame: Buffer): Promise<CrestMatchSide[]> {
    const lib = await this.loadLibrary();
    if (lib.size === 0) return [];

    const meta = await sharp(frame).metadata();
    const w = meta.width ?? 1920;
    const h = meta.height ?? 1080;

    const crops: Array<{ side: 'left' | 'right'; buf: Buffer }> = [
      {
        side: 'left',
        buf: await sharp(frame)
          .extract({
            left: Math.round(w * 0.035),
            top: Math.round(h * 0.1),
            width: Math.round(w * 0.075),
            height: Math.round(h * 0.14),
          })
          .resize(8, 8, { fit: 'fill' })
          .greyscale()
          .raw()
          .toBuffer(),
      },
      {
        side: 'right',
        buf: await sharp(frame)
          .extract({
            left: Math.round(w * 0.89),
            top: Math.round(h * 0.1),
            width: Math.round(w * 0.075),
            height: Math.round(h * 0.14),
          })
          .resize(8, 8, { fit: 'fill' })
          .greyscale()
          .raw()
          .toBuffer(),
      },
    ];

    const out: CrestMatchSide[] = [];
    for (const { side, buf } of crops) {
      if (buf.length < 64) continue;
      const hash = averageHashGrey8x8(buf.subarray(0, 64));
      let bestKey = '';
      let bestD = 999;
      for (const [clubKey, ref] of lib) {
        const d = hamming64(hash, ref);
        if (d < bestD) {
          bestD = d;
          bestKey = clubKey;
        }
      }
      if (bestKey && bestD <= MAX_HASH_DISTANCE) {
        out.push({ side, clubKey: bestKey, hammingDistance: bestD });
      }
    }
    return out;
  }
}
