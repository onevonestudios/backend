import { Injectable, Logger } from '@nestjs/common';
import { execFile } from 'child_process';
import { promisify } from 'util';
import sharp from 'sharp';
import { ConfigService } from '../config/config.service';
import { ScoreScannerService } from '../score-scanner/score-scanner.service';
import {
  capVodSampleOffsets,
  collectVodSampleOffsets,
  type ScoreTimelinePoint,
} from './score-timeline.util';
import { textContainsVerificationCode } from './verification-code-text.util';

const execFileAsync = promisify(execFile);

const EARLY_OFFSETS_SEC = [12, 24, 36, 48, 72];
const VERIFICATION_WINDOW_SEC = 90;

@Injectable()
export class StreamContentAnalysisService {
  private readonly logger = new Logger(StreamContentAnalysisService.name);
  private readonly ffmpegBinary: string;
  private readonly ffmpegFrameTimeoutMs: number;

  constructor(
    private readonly scoreScanner: ScoreScannerService,
    private readonly configService: ConfigService,
  ) {
    this.ffmpegBinary = this.configService.get('FFMPEG_PATH').trim() || 'ffmpeg';
    this.ffmpegFrameTimeoutMs = this.configService.get(
      'VOD_FFMPEG_FRAME_TIMEOUT_MS',
    );
  }

  /** Public hook for crest / nameplate sampling at an arbitrary VOD timestamp. */
  async grabVodFrame(
    vodUrl: string,
    offsetSec: number,
  ): Promise<Buffer | null> {
    return this.ffmpegExtractPngFrame(vodUrl, offsetSec);
  }

  private async ffmpegExtractPngFrame(
    inputUrl: string,
    offsetSec: number,
  ): Promise<Buffer | null> {
    try {
      const { stdout } = await execFileAsync(
        this.ffmpegBinary,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-ss',
          String(offsetSec),
          '-i',
          inputUrl,
          '-frames:v',
          '1',
          '-f',
          'image2pipe',
          '-vcodec',
          'png',
          '-',
        ],
        {
          encoding: 'buffer',
          maxBuffer: 15 * 1024 * 1024,
          timeout: this.ffmpegFrameTimeoutMs,
        },
      );
      if (!stdout || !Buffer.isBuffer(stdout) || stdout.length < 100) {
        return null;
      }
      return stdout;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const enoentHint =
        message.includes('ENOENT') && message.includes('ffmpeg')
          ? ' Install ffmpeg or set FFMPEG_PATH (e.g. /opt/homebrew/bin/ffmpeg on Apple Silicon).'
          : '';
      this.logger.warn(
        `ffmpeg frame extract failed at ${offsetSec}s: ${message}${enoentHint}`,
      );
      return null;
    }
  }

  async verificationCodeVisibleInEarlyFrames(
    vodUrl: string,
    verificationCode: string,
    vodKickoffOffsetSec = 0,
  ): Promise<boolean> {
    const code = verificationCode.trim();
    if (code.length < 4) return false;

    const kickoff = Math.max(0, vodKickoffOffsetSec);
    const checks = EARLY_OFFSETS_SEC.filter((sec) => sec <= VERIFICATION_WINDOW_SEC).map(
      async (sec) => {
        const buf = await this.ffmpegExtractPngFrame(vodUrl, kickoff + sec);
        if (!buf) return false;
        const text = await this.scoreScanner.extractRawTextFromImageBuffer(buf);
        return textContainsVerificationCode(text, code);
      },
    );
    const hits = await Promise.all(checks);
    return hits.some(Boolean);
  }

  /**
   * Sample VOD at staggered offsets (30s grid, denser last 5m, half-time window) in **match-relative**
   * seconds, then seek at `vodKickoffOffsetSec + t` so long broadcasts are read at the right segment.
   * `offsetMs` in returned points is **VOD-absolute** (from VOD t=0); use {@link alignTimelineToMatchKickoff}.
   */
  async buildScoreTimelineFromVod(
    vodUrl: string,
    matchDurationSecEstimate: number,
    vodKickoffOffsetSec = 0,
  ): Promise<ScoreTimelinePoint[]> {
    const kickoff = Math.max(0, vodKickoffOffsetSec);
    const maxSamples = this.configService.get('VOD_TIMELINE_MAX_SAMPLES');
    const concurrency = this.configService.get('VOD_FFMPEG_EXTRACT_CONCURRENCY');

    let offsets = collectVodSampleOffsets(matchDurationSecEstimate);
    offsets = capVodSampleOffsets(offsets, maxSamples);

    const points: ScoreTimelinePoint[] = [];

    for (let i = 0; i < offsets.length; i += concurrency) {
      const batch = offsets.slice(i, i + concurrency);
      const batchPoints = await Promise.all(
        batch.map(async (t) => {
          const vodT = kickoff + t;
          const buf = await this.ffmpegExtractPngFrame(vodUrl, vodT);
          if (!buf) return null;
          const scan = await this.scoreScanner.getScoreFromScreenshot(buf, [], []);
          if (
            !scan ||
            'failureReason' in scan ||
            typeof scan.player1Score !== 'number' ||
            typeof scan.player2Score !== 'number'
          ) {
            return null;
          }
          return {
            offsetMs: vodT * 1000,
            homeScore: scan.player1Score,
            awayScore: scan.player2Score,
          } satisfies ScoreTimelinePoint;
        }),
      );
      for (const p of batchPoints) {
        if (p) points.push(p);
      }
    }

    return points;
  }

  /** OCR top-center strip (overhead nameplate / broadcast graphics). */
  async sampleOverheadNameplateOcr(
    vodUrl: string,
    vodOffsetSec: number,
  ): Promise<string | null> {
    const buf = await this.ffmpegExtractPngFrame(vodUrl, vodOffsetSec);
    if (!buf) return null;
    const meta = await sharp(buf).metadata();
    const w = meta.width ?? 1920;
    const h = meta.height ?? 1080;
    const crop = await sharp(buf)
      .extract({
        left: Math.round(w * 0.22),
        top: Math.round(h * 0.02),
        width: Math.round(w * 0.56),
        height: Math.round(h * 0.11),
      })
      .png()
      .toBuffer();
    const text = await this.scoreScanner.extractRawTextFromImageBuffer(crop);
    const t = text?.trim();
    return t && t.length >= 3 ? t : null;
  }
}
