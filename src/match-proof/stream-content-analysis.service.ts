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
import {
  textContainsRoomCode,
  textContainsVerificationCode,
} from './verification-code-text.util';
import {
  ffmpegHttpInputArgs,
  ffmpegPngFrameArgs,
  resolveFfmpegBinary,
} from './ffmpeg-extract.util';

export type VodKickoffAnchorScanResult = {
  /** Seconds from VOD t=0 to first confirmed on-screen token (with confirm gap), or null. */
  offsetSec: number | null;
  matchedToken: 'verification' | 'room' | null;
  /** FFmpeg extractions counted (each OCR pass uses one frame extract). */
  probesUsed: number;
};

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
    this.ffmpegBinary = resolveFfmpegBinary(
      this.configService.get('FFMPEG_PATH'),
    );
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

  /**
   * Extract multiple evenly-spaced frames in a single ffmpeg invocation.
   * Dramatically faster than N individual calls for dense clusters (e.g. the
   * end-of-match window) because ffmpeg seeks once and streams continuously.
   *
   * @param vodUrl - remote or local video URL
   * @param startSec - VOD timestamp of the first frame
   * @param intervalSec - seconds between consecutive frames
   * @param count - how many frames to extract
   * @returns array of PNG Buffers (may be shorter than `count` if the stream ends early)
   */
  async grabVodFramesRange(
    vodUrl: string,
    startSec: number,
    intervalSec: number,
    count: number,
  ): Promise<Buffer[]> {
    if (count <= 0 || intervalSec <= 0) return [];

    // Give the batch call enough wall time: at least 2 s per frame + the base timeout.
    const batchTimeoutMs = Math.max(
      this.ffmpegFrameTimeoutMs,
      count * 2_000 + 15_000,
    );
    // PNG at 1080p is roughly 2–4 MB; 80 MB is safe for up to ~30 frames.
    const maxBufBytes = Math.max(80 * 1024 * 1024, count * 4 * 1024 * 1024);
    // Stream for slightly longer than the exact window to make sure the last frame is included.
    const durationSec = intervalSec * count + Math.ceil(intervalSec / 2);

    try {
      const { stdout } = await execFileAsync(
        this.ffmpegBinary,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          ...ffmpegHttpInputArgs(vodUrl),
          '-ss',
          String(startSec),
          '-i',
          vodUrl,
          '-t',
          String(durationSec),
          '-vf',
          `fps=1/${intervalSec}`,
          '-f',
          'image2pipe',
          '-vcodec',
          'png',
          '-',
        ],
        {
          encoding: 'buffer',
          maxBuffer: maxBufBytes,
          timeout: batchTimeoutMs,
        },
      );

      if (!stdout || !Buffer.isBuffer(stdout) || stdout.length < 100) {
        return [];
      }

      return this.splitPngFrames(stdout);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `ffmpeg batch frame extract failed (start=${startSec}s count=${count} interval=${intervalSec}s): ${message}`,
      );
      return [];
    }
  }

  /**
   * Split a concatenated buffer of back-to-back PNG images into individual frames.
   * ffmpeg's image2pipe codec writes raw PNG streams with no delimiter; each PNG
   * ends with the fixed 12-byte IEND chunk (length=0, type=IEND, CRC=AE426082).
   */
  private splitPngFrames(data: Buffer): Buffer[] {
    // The IEND chunk is always exactly these 12 bytes in any valid PNG.
    const IEND = Buffer.from([
      0x00, 0x00, 0x00, 0x00, // chunk length = 0
      0x49, 0x45, 0x4e, 0x44, // "IEND"
      0xae, 0x42, 0x60, 0x82, // CRC32 of "IEND" with empty data
    ]);

    const frames: Buffer[] = [];
    let start = 0;

    while (start < data.length) {
      const iendPos = data.indexOf(IEND, start);
      if (iendPos < 0) break;
      const frameEnd = iendPos + IEND.length;
      if (frameEnd > start) {
        frames.push(Buffer.from(data.subarray(start, frameEnd)));
      }
      start = frameEnd;
    }

    return frames;
  }

  private async ffmpegExtractPngFrame(
    inputUrl: string,
    offsetSec: number,
  ): Promise<Buffer | null> {
    for (const seekAfterInput of [false, true]) {
      try {
        const { stdout } = await execFileAsync(
          this.ffmpegBinary,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            ...ffmpegPngFrameArgs(inputUrl, offsetSec, seekAfterInput),
          ],
          {
            encoding: 'buffer',
            maxBuffer: 15 * 1024 * 1024,
            timeout: this.ffmpegFrameTimeoutMs,
          },
        );
        if (stdout && Buffer.isBuffer(stdout) && stdout.length >= 100) {
          return stdout;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const enoentHint =
          message.includes('ENOENT') && message.includes('ffmpeg')
            ? ` ffmpeg binary ${this.ffmpegBinary} is missing. Unset FFMPEG_PATH in the container or set it to /usr/local/bin/ffmpeg.`
            : '';
        this.logger.warn(
          `ffmpeg frame extract failed at ${offsetSec}s: ${message}${enoentHint}`,
        );
      }
    }
    return null;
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
   * `offsetMs` in returned points is **VOD-absolute** (from VOD t=0); subtract kickoff with
   * {@link alignTimelineToVodKickoffOffsetSec} (or {@link alignTimelineToMatchKickoff} for API-only kickoff).
   */
  async buildScoreTimelineFromVod(
    vodUrl: string,
    matchDurationSecEstimate: number,
    vodKickoffOffsetSec = 0,
    scoreOcrContext?: {
      player1Usernames: string[];
      player2Usernames: string[];
    },
  ): Promise<ScoreTimelinePoint[]> {
    const kickoff = Math.max(0, vodKickoffOffsetSec);
    const maxSamples = this.configService.get('VOD_TIMELINE_MAX_SAMPLES');
    const concurrency = this.configService.get('VOD_FFMPEG_EXTRACT_CONCURRENCY');
    const p1Names = scoreOcrContext?.player1Usernames ?? [];
    const p2Names = scoreOcrContext?.player2Usernames ?? [];

    const baseIntervalSec = this.configService.get(
      'VOD_TIMELINE_BASE_INTERVAL_SEC',
    );
    let offsets = collectVodSampleOffsets(
      matchDurationSecEstimate,
      baseIntervalSec,
    );
    offsets = capVodSampleOffsets(offsets, maxSamples);

    const points: ScoreTimelinePoint[] = [];

    for (let i = 0; i < offsets.length; i += concurrency) {
      const batch = offsets.slice(i, i + concurrency);
      const batchPoints = await Promise.all(
        batch.map(async (t) => {
          const vodT = kickoff + t;
          const buf = await this.ffmpegExtractPngFrame(vodUrl, vodT);
          if (!buf) return null;
          const scan = await this.scoreScanner.getScoreFromScreenshot(
            buf,
            p1Names,
            p2Names,
          );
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

  /**
   * Coarse stride + refine + paired-frame confirmation to find first VOD timestamp where
   * verification or room code appears on-screen (optional vs API `streamStartedAt` / `matchStartedAt`).
   *
   * @param hintOffsetSec - API-derived estimate of where in the VOD the match starts.
   *   When supplied the coarse scan begins near this offset (±3 strides) so that the
   *   common case — a long pre-match broadcast — converges in ~3–5 pairs instead of 30+.
   *   If the code is not found in the hint window the scan falls back to the full range.
   */
  async findKickoffAnchorOnVod(
    vodUrl: string,
    verificationCode: string,
    roomCode: string | null | undefined,
    hintOffsetSec?: number,
  ): Promise<VodKickoffAnchorScanResult> {
    let probesUsed = 0;

    if (!this.configService.get('VOD_KICKOFF_CODE_SCAN_ENABLED')) {
      return { offsetSec: null, matchedToken: null, probesUsed: 0 };
    }

    const maxProbes = this.configService.get('VOD_KICKOFF_CODE_SCAN_MAX_PROBES');
    const maxScan = this.configService.get('VOD_KICKOFF_CODE_SCAN_MAX_SEC');
    const stride = this.configService.get('VOD_KICKOFF_CODE_SCAN_STRIDE_SEC');
    const refineStep = this.configService.get('VOD_KICKOFF_CODE_SCAN_REFINE_STEP_SEC');
    const confirmGap = this.configService.get('VOD_KICKOFF_CODE_SCAN_CONFIRM_GAP_SEC');

    const v = verificationCode.trim();
    const rc = (roomCode ?? '').trim();

    const extractAndOcr = async (sec: number): Promise<string | null> => {
      const buf = await this.ffmpegExtractPngFrame(vodUrl, sec);
      if (!buf) return null;
      return this.scoreScanner.extractRawTextFromImageBuffer(buf);
    };

    // Both confirmation frames are independent — fetch them in parallel to halve
    // per-pair wall-clock time. Probe slots are reserved up-front to stay within budget.
    const confirmedPair = async (
      baseSec: number,
      kind: 'verification' | 'room',
    ): Promise<boolean> => {
      if (probesUsed + 2 > maxProbes) return false;
      probesUsed += 2;
      const [t1, t2] = await Promise.all([
        extractAndOcr(baseSec),
        extractAndOcr(baseSec + confirmGap),
      ]);
      if (!t1 || !t2) return false;
      if (kind === 'verification') {
        return (
          v.length >= 4 &&
          textContainsVerificationCode(t1, v) &&
          textContainsVerificationCode(t2, v)
        );
      }
      return (
        rc.length >= 4 &&
        textContainsRoomCode(t1, rc) &&
        textContainsRoomCode(t2, rc)
      );
    };

    const scanKind = async (
      kind: 'verification' | 'room',
    ): Promise<number | null> => {
      if (kind === 'verification' && v.length < 4) return null;
      if (kind === 'room' && rc.length < 4) return null;

      // Build an ordered probe list: try the hint window first (match is most likely
      // near the API-derived offset), then cover the remaining range as a fallback.
      const nearStart =
        hintOffsetSec != null && hintOffsetSec > 0
          ? Math.max(0, hintOffsetSec - stride * 3)
          : 0;
      const probePositions: number[] = [];
      for (let t = nearStart; t <= maxScan; t += stride) {
        probePositions.push(t);
      }
      // Positions before the hint window appended at the end (fallback only).
      for (let t = 0; t < nearStart; t += stride) {
        probePositions.push(t);
      }

      let coarse: number | null = null;
      for (const t of probePositions) {
        if (probesUsed + 2 > maxProbes) break;
        if (await confirmedPair(t, kind)) {
          coarse = t;
          break;
        }
      }
      if (coarse == null) return null;

      const lo = Math.max(0, coarse - stride);
      let best = coarse;
      for (
        let u = lo;
        u <= coarse && probesUsed + 2 <= maxProbes;
        u += refineStep
      ) {
        if (await confirmedPair(u, kind)) {
          best = u;
          break;
        }
      }
      return best;
    };

    if (v.length >= 4) {
      const off = await scanKind('verification');
      if (off != null) {
        return {
          offsetSec: off,
          matchedToken: 'verification',
          probesUsed,
        };
      }
    }
    if (rc.length >= 4) {
      const off = await scanKind('room');
      if (off != null) {
        return { offsetSec: off, matchedToken: 'room', probesUsed };
      }
    }
    return { offsetSec: null, matchedToken: null, probesUsed };
  }
}
