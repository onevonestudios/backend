import { Injectable, Logger } from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';
import sharp from 'sharp';
import { ScoreScannerService } from '../score-scanner/score-scanner.service';
import { StreamContentAnalysisService } from './stream-content-analysis.service';
import { ConfigService } from '../config/config.service';
import { VodScoreVisionService } from './vod-score-vision.service';

export interface AgentScoreResult {
  homeScore: number;
  awayScore: number;
  confidence: number;
  source: 'FULL_TIME_BANNER' | 'HUD_CONSENSUS' | 'POST_MATCH_SCREEN';
  supportCount: number;
  dominantShare: number;
  runnerUpCount: number;
  reliableForSelection: boolean;
  samplesAttempted: number;
  samplesSucceeded: number;
}

/** Always includes frame counts; `scores` is null when agent is off or no frame reads succeeded. */
export interface VodScoreAgentExtractionOutcome {
  scores: AgentScoreResult | null;
  samplesAttempted: number;
  samplesSucceeded: number;
  agentDisabled: boolean;
}

interface FrameScoreRead {
  homeScore: number;
  awayScore: number;
  offsetSec: number;
  confidence: number;
  fullTimeBannerDetected: boolean;
  isPostMatch: boolean;
  isStoppageTime: boolean;
  provider: 'OCR' | 'ANTHROPIC' | 'OLLAMA';
}

/** Defaults match config schema when env unset (see VOD_SCORE_AGENT_*). */
const DEFAULT_END_WINDOW_SEC = 60;
const DEFAULT_END_INTERVAL_SEC = 5;
const DEFAULT_STOPPAGE_BUFFER_SEC = 600;
const DEFAULT_STOPPAGE_INTERVAL_SEC = 30;
const DEFAULT_POST_WINDOW_SEC = 30;
const DEFAULT_POST_INTERVAL_SEC = 8;

/** Internal shape produced by buildAgentPhases. */
interface AgentOffsetSample {
  offsetSec: number;
  isPostMatch: boolean;
  isStoppageTime: boolean;
}

/** A contiguous time window to sample, grouped for efficient batch extraction. */
interface AgentPhase {
  /** Offset (relative to kickoff) of the first frame in this phase. */
  startSec: number;
  intervalSec: number;
  count: number;
  isPostMatch: boolean;
  isStoppageTime: boolean;
  /**
   * Use a single ffmpeg call that streams the window continuously.
   * Best for dense clusters where frames are in the same HLS segments.
   */
  batchExtract: boolean;
}

interface ExtractedFrame {
  sample: AgentOffsetSample;
  buffer: Buffer;
}

const FULL_TIME_LAYOUT_REGION = {
  left: 560,
  top: 780,
  width: 820,
  height: 240,
};

const FULL_TIME_REGEX = /FULL[\s-]?TIME/i;

@Injectable()
export class VodScoreAgentService {
  private readonly logger = new Logger(VodScoreAgentService.name);

  constructor(
    private readonly scoreScanner: ScoreScannerService,
    private readonly contentAnalysis: StreamContentAnalysisService,
    private readonly configService: ConfigService,
    private readonly visionReader: VodScoreVisionService,
  ) {}

  /**
   * @param matchDurationSec - in-room match length (seconds).
   * @param vodKickoffOffsetSec - VOD time (seconds) where match kickoff occurs (stream go-live vs room kickoff).
   */
  async extractFinalScore(
    vodUrl: string,
    matchDurationSec: number,
    vodKickoffOffsetSec = 0,
    scoreOcrContext?: {
      player1Usernames: string[];
      player2Usernames: string[];
    },
  ): Promise<VodScoreAgentExtractionOutcome> {
    if (!this.configService.get('VOD_SCORE_AGENT_ENABLED')) {
      return {
        scores: null,
        samplesAttempted: 0,
        samplesSucceeded: 0,
        agentDisabled: true,
      };
    }

    const kickoff = Math.max(0, vodKickoffOffsetSec);
    const p1Names = scoreOcrContext?.player1Usernames ?? [];
    const p2Names = scoreOcrContext?.player2Usernames ?? [];
    const provider = this.resolveProvider();

    const phases = this.buildAgentPhases(matchDurationSec, {
      endWindowSec: this.configService.get('VOD_SCORE_AGENT_END_WINDOW_SEC'),
      endIntervalSec: this.configService.get('VOD_SCORE_AGENT_END_INTERVAL_SEC'),
      stoppageBufferSec: this.configService.get(
        'VOD_SCORE_AGENT_STOPPAGE_TIME_BUFFER_SEC',
      ),
      stoppageIntervalSec: this.configService.get(
        'VOD_SCORE_AGENT_STOPPAGE_TIME_INTERVAL_SEC',
      ),
      postWindowSec: this.configService.get('VOD_SCORE_AGENT_POST_MATCH_WINDOW_SEC'),
      postIntervalSec: this.configService.get('VOD_SCORE_AGENT_POST_MATCH_INTERVAL_SEC'),
    });

    const totalFrames = phases.reduce((s, p) => s + p.count, 0);
    this.logger.log(
      `VOD score agent starting (provider=${provider} phases=${phases.length} frames=${totalFrames}): ` +
        phases.map((p) => `${p.isStoppageTime ? 'stoppage' : p.isPostMatch ? 'post' : 'end'}(n=${p.count},int=${p.intervalSec}s,batch=${p.batchExtract})`).join(' '),
    );

    // ── Stage 1: Extract all frames ────────────────────────────────────────────
    // Batch phases (dense clusters) use a single ffmpeg that streams once.
    // Individual phases use concurrent single-frame ffmpeg calls so we only
    // download the exact HLS segments we need.
    const ffmpegConcurrency = this.configService.get('VOD_FFMPEG_EXTRACT_CONCURRENCY');
    const extractedFrames = await this.extractAllPhaseFrames(
      vodUrl,
      kickoff,
      phases,
      ffmpegConcurrency,
    );

    const attempted = totalFrames;
    if (extractedFrames.length === 0) {
      this.logger.warn(
        `VOD score agent: no frames could be extracted (attempted=${attempted})`,
      );
      return { scores: null, samplesAttempted: attempted, samplesSucceeded: 0, agentDisabled: false };
    }

    // ── Stage 2: Analyze frames ────────────────────────────────────────────────
    // Runs independently of extraction at the Anthropic rate-limit concurrency.
    const maxInFlight = this.configService.get('VOD_SCORE_AGENT_MAX_IN_FLIGHT');
    const reads = await this.analyzeExtractedFrames(
      extractedFrames,
      { player1Usernames: p1Names, player2Usernames: p2Names },
      provider,
      maxInFlight,
    );

    if (reads.length === 0) {
      this.logger.warn(
        `VOD score agent found no readable frames via ${provider} (attempted=${attempted})`,
      );
      return {
        scores: null,
        samplesAttempted: attempted,
        samplesSucceeded: 0,
        agentDisabled: false,
      };
    }

    const scores = this.buildConsensus(reads, attempted);
    if (scores) {
      this.logger.log(
        `VOD score agent consensus via ${provider}: ${scores.homeScore}-${scores.awayScore} conf=${scores.confidence.toFixed(2)} support=${scores.supportCount}/${reads.length} source=${scores.source}`,
      );
    }
    return {
      scores,
      samplesAttempted: attempted,
      samplesSucceeded: reads.length,
      agentDisabled: false,
    };
  }

  /**
   * Returns one AgentPhase per sampling window.
   * The end-window phase is marked batchExtract=true because its frames are
   * densely clustered in a handful of HLS segments — one ffmpeg streams them
   * all in a single pass. The sparse stoppage and post-match phases use
   * individual seeks, which avoids downloading minutes of unused video.
   */
  private buildAgentPhases(
    durationSec: number,
    opts: {
      endWindowSec: number;
      endIntervalSec: number;
      stoppageBufferSec: number;
      stoppageIntervalSec: number;
      postWindowSec: number;
      postIntervalSec: number;
    },
  ): AgentPhase[] {
    const endWindow = Number.isFinite(opts.endWindowSec) ? opts.endWindowSec : DEFAULT_END_WINDOW_SEC;
    const endInterval = Number.isFinite(opts.endIntervalSec) ? opts.endIntervalSec : DEFAULT_END_INTERVAL_SEC;
    const stoppageBuffer = Number.isFinite(opts.stoppageBufferSec) ? opts.stoppageBufferSec : DEFAULT_STOPPAGE_BUFFER_SEC;
    const stoppageInterval = Number.isFinite(opts.stoppageIntervalSec) ? opts.stoppageIntervalSec : DEFAULT_STOPPAGE_INTERVAL_SEC;
    const postWindow = Number.isFinite(opts.postWindowSec) ? opts.postWindowSec : DEFAULT_POST_WINDOW_SEC;
    const postInterval = Number.isFinite(opts.postIntervalSec) ? opts.postIntervalSec : DEFAULT_POST_INTERVAL_SEC;

    const phases: AgentPhase[] = [];

    // Phase 1 — regulation time end window (dense cluster → single ffmpeg pass)
    const endStart = Math.max(0, durationSec - endWindow);
    const endCount = Math.floor((durationSec - endStart) / endInterval) + 1;
    if (endCount > 0) {
      phases.push({
        startSec: endStart,
        intervalSec: endInterval,
        count: endCount,
        isPostMatch: false,
        isStoppageTime: false,
        batchExtract: true,
      });
    }

    // Phase 2 — stoppage time window (sparse over ~10 min → individual seeks)
    if (stoppageBuffer > 0 && stoppageInterval > 0) {
      const stoppageCount = Math.floor(stoppageBuffer / stoppageInterval);
      if (stoppageCount > 0) {
        phases.push({
          startSec: durationSec + stoppageInterval,
          intervalSec: stoppageInterval,
          count: stoppageCount,
          isPostMatch: false,
          isStoppageTime: true,
          batchExtract: false,
        });
      }
    }

    // Phase 3 — post-match screens (small window → individual seeks)
    if (postWindow > 0 && postInterval > 0) {
      const postStart = durationSec + stoppageBuffer + postInterval;
      const postCount = Math.floor(postWindow / postInterval);
      if (postCount > 0) {
        phases.push({
          startSec: postStart,
          intervalSec: postInterval,
          count: postCount,
          isPostMatch: true,
          isStoppageTime: false,
          batchExtract: false,
        });
      }
    }

    return phases;
  }

  /**
   * Stage 1 — extract raw frame buffers for all phases.
   * Batch phases use a single continuous ffmpeg pass (fast for dense clusters).
   * Individual phases use concurrent single-frame seeks (efficient for sparse timestamps).
   */
  private async extractAllPhaseFrames(
    vodUrl: string,
    kickoffSec: number,
    phases: AgentPhase[],
    ffmpegConcurrency: number,
  ): Promise<ExtractedFrame[]> {
    const results: ExtractedFrame[] = [];

    for (const phase of phases) {
      if (phase.batchExtract) {
        // Single ffmpeg call for the entire dense window.
        const vodStartSec = kickoffSec + phase.startSec;
        const t0 = Date.now();
        const buffers = await this.contentAnalysis.grabVodFramesRange(
          vodUrl,
          vodStartSec,
          phase.intervalSec,
          phase.count,
        );
        this.logger.debug(
          `Batch extraction: ${buffers.length}/${phase.count} frames from ${vodStartSec}s in ${Date.now() - t0}ms`,
        );
        for (let i = 0; i < buffers.length; i++) {
          const buf = buffers[i];
          if (buf && buf.length > 100) {
            results.push({
              sample: {
                offsetSec: Math.floor(phase.startSec + i * phase.intervalSec),
                isPostMatch: phase.isPostMatch,
                isStoppageTime: phase.isStoppageTime,
              },
              buffer: buf,
            });
          }
        }
      } else {
        // Individual concurrent seeks — only downloads the needed HLS segments.
        const samples: AgentOffsetSample[] = Array.from({ length: phase.count }, (_, i) => ({
          offsetSec: Math.floor(phase.startSec + i * phase.intervalSec),
          isPostMatch: phase.isPostMatch,
          isStoppageTime: phase.isStoppageTime,
        }));

        for (let i = 0; i < samples.length; i += ffmpegConcurrency) {
          const batch = samples.slice(i, i + ffmpegConcurrency);
          const batchResults = await Promise.all(
            batch.map(async (sample) => {
              try {
                const buf = await this.contentAnalysis.grabVodFrame(
                  vodUrl,
                  kickoffSec + sample.offsetSec,
                );
                if (!buf || buf.length < 100) return null;
                return { sample, buffer: buf } satisfies ExtractedFrame;
              } catch {
                return null;
              }
            }),
          );
          for (const r of batchResults) {
            if (r) results.push(r);
          }
        }
      }
    }

    return results;
  }

  /**
   * Stage 2 — run vision / OCR analysis on pre-extracted frames.
   * Decoupled from extraction so the two stages use independent concurrency limits.
   *
   * Frames are processed latest-timestamp-first so the most reliable reads
   * (deepest into stoppage time) are gathered early and can trigger an
   * early-exit before we pay for frames we don't need.
   */
  private async analyzeExtractedFrames(
    frames: ExtractedFrame[],
    scoreOcrContext: { player1Usernames: string[]; player2Usernames: string[] },
    provider: 'ocr' | 'anthropic' | 'ollama',
    maxInFlight: number,
  ): Promise<FrameScoreRead[]> {
    const reads: FrameScoreRead[] = [];
    const concurrency = Math.max(1, maxInFlight);

    // Latest frames first — deepest stoppage-time reads are the most accurate
    // and produce a solid consensus sooner, enabling earlier exit.
    const sorted = [...frames].sort((a, b) => b.sample.offsetSec - a.sample.offsetSec);

    for (let i = 0; i < sorted.length; i += concurrency) {
      const batch = sorted.slice(i, i + concurrency);
      const batchReads = await Promise.all(
        batch.map(async ({ sample, buffer }) => {
          try {
            return await this.analyzeFrameBuffer(buffer, sample, scoreOcrContext, provider);
          } catch (err) {
            this.logger.debug(
              `Frame analysis at ${sample.offsetSec}s failed: ${err instanceof Error ? err.message : String(err)}`,
            );
            return null;
          }
        }),
      );
      for (const r of batchReads) {
        if (r) reads.push(r);
      }

      // Early-exit: if we already have a high-confidence consensus, don't pay
      // for the remaining (earlier/less-useful) frames.
      if (provider === 'anthropic' && reads.length >= 3) {
        const tentative = this.buildConsensus(reads, sorted.length);
        if (
          tentative &&
          tentative.confidence >= 0.72 &&
          tentative.supportCount >= 3 &&
          tentative.dominantShare >= 0.55
        ) {
          this.logger.log(
            `Early-exit analysis: consensus ${tentative.homeScore}-${tentative.awayScore} ` +
              `conf=${tentative.confidence.toFixed(2)} support=${tentative.supportCount} after ${reads.length}/${sorted.length} frames`,
          );
          break;
        }
      }
    }

    return reads;
  }

  /**
   * Analyze a single pre-extracted frame buffer via the chosen provider.
   * Previously the body of readFrameScore() — now decoupled from extraction.
   */
  private async analyzeFrameBuffer(
    frameBuffer: Buffer,
    sample: AgentOffsetSample,
    scoreOcrContext: { player1Usernames: string[]; player2Usernames: string[] },
    provider: 'ocr' | 'anthropic' | 'ollama',
  ): Promise<FrameScoreRead | null> {
    if (provider === 'anthropic' || provider === 'ollama') {
      // Local pixel check — skips the vision API entirely for frames that are
      // obviously not a live-gameplay screen (black transitions, uniform loading
      // screens, full-white overlays). Costs nothing; catches ~20-40% of frames.
      const hudPresent = await this.visionReader.hudLikelyPresent(frameBuffer);
      if (!hudPresent) {
        this.logger.debug(`Pre-filter rejected frame at ${sample.offsetSec}s (no HUD signal)`);
        await this.maybeWriteDebugFrame(frameBuffer, sample, null, provider);
        return null;
      }

      const visionRead = await this.visionReader.readScoreFromFrame(frameBuffer, {
        offsetSec: sample.offsetSec,
        isPostMatch: sample.isPostMatch,
      });
      await this.maybeWriteDebugFrame(
        frameBuffer,
        sample,
        visionRead
          ? {
              homeScore: visionRead.homeScore,
              awayScore: visionRead.awayScore,
              fullTimeBannerDetected: visionRead.fullTimeBanner,
            }
          : null,
        provider,
      );
      if (!visionRead) return null;
      return {
        homeScore: visionRead.homeScore,
        awayScore: visionRead.awayScore,
        offsetSec: sample.offsetSec,
        confidence: visionRead.confidence,
        fullTimeBannerDetected: visionRead.fullTimeBanner,
        isPostMatch: sample.isPostMatch,
        isStoppageTime: sample.isStoppageTime,
        provider: provider === 'ollama' ? 'OLLAMA' : 'ANTHROPIC',
      };
    }

    const scan = await this.scoreScanner.getScoreFromScreenshot(
      frameBuffer,
      scoreOcrContext.player1Usernames,
      scoreOcrContext.player2Usernames,
    );
    if (
      !scan ||
      'failureReason' in scan ||
      typeof scan.player1Score !== 'number' ||
      typeof scan.player2Score !== 'number'
    ) {
      await this.maybeWriteDebugFrame(frameBuffer, sample, null, provider);
      return null;
    }

    const fullTimeBannerDetected = await this.detectFullTimeBanner(frameBuffer);
    const read: FrameScoreRead = {
      homeScore: scan.player1Score,
      awayScore: scan.player2Score,
      offsetSec: sample.offsetSec,
      confidence: this.estimateOcrConfidence(sample.isPostMatch, fullTimeBannerDetected),
      fullTimeBannerDetected,
      isPostMatch: sample.isPostMatch,
      isStoppageTime: sample.isStoppageTime,
      provider: 'OCR',
    };
    await this.maybeWriteDebugFrame(frameBuffer, sample, read, provider);
    return read;
  }

  private async detectFullTimeBanner(frameBuffer: Buffer): Promise<boolean> {
    try {
      const text = await this.scoreScanner.extractTextFromRegion(
        frameBuffer,
        FULL_TIME_LAYOUT_REGION,
        { contrast: 2.5 },
      );
      return FULL_TIME_REGEX.test(text);
    } catch {
      return false;
    }
  }

  private resolveProvider(): 'ocr' | 'anthropic' | 'ollama' {
    const configured = this.configService.get('VOD_SCORE_AGENT_PROVIDER');
    if (configured === 'ocr') {
      return 'ocr';
    }

    if (configured === 'anthropic') {
      if (this.visionReader.isConfigured()) {
        return 'anthropic';
      }
      this.logger.warn(
        'VOD score agent Anthropic provider requested but ANTHROPIC_API_KEY is missing; falling back to OCR',
      );
      return 'ocr';
    }

    if (configured === 'ollama') {
      if (this.visionReader.isConfigured()) {
        return 'ollama';
      }
      this.logger.warn(
        'VOD score agent Ollama provider requested but VOD_SCORE_OLLAMA_BASE_URL is not configured; falling back to OCR',
      );
      return 'ocr';
    }

    // auto: VodScoreVisionService.resolveVisionProvider() picks Anthropic → Ollama → none
    return this.visionReader.isConfigured() ? 'anthropic' : 'ocr';
  }

  private estimateOcrConfidence(
    isPostMatch: boolean,
    fullTimeBannerDetected: boolean,
  ): number {
    if (fullTimeBannerDetected) {
      return 0.82;
    }
    if (isPostMatch) {
      return 0.68;
    }
    return 0.58;
  }

  private async maybeWriteDebugFrame(
    frameBuffer: Buffer,
    sample: { offsetSec: number; isPostMatch: boolean; isStoppageTime: boolean },
    read:
      | Pick<
          FrameScoreRead,
          'homeScore' | 'awayScore' | 'fullTimeBannerDetected'
        >
      | null,
    provider: 'ocr' | 'anthropic' | 'ollama',
  ): Promise<void> {
    if (!this.configService.get('VOD_SCORE_AGENT_DEBUG_SAVE_FRAMES')) {
      return;
    }

    try {
      const dir = path.resolve(
        process.cwd(),
        'debug_frames',
        'vod-score-agent',
      );
      await fs.mkdir(dir, { recursive: true });

      const scorePart = read
        ? `home-${read.homeScore}_away-${read.awayScore}`
        : 'miss';
      const ftPart = read?.fullTimeBannerDetected ? '_ft' : '';
      const phasePart = sample.isPostMatch
        ? 'post'
        : sample.isStoppageTime
          ? 'stoppage'
          : 'timeline';
      const fileName = `${provider}_${phasePart}_${sample.offsetSec}s_${scorePart}${ftPart}.jpg`;
      const jpg = await sharp(frameBuffer).jpeg({ quality: 90 }).toBuffer();
      await fs.writeFile(path.join(dir, fileName), jpg);
    } catch (err) {
      this.logger.debug(
        `Debug frame write failed at ${sample.offsetSec}s: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private buildConsensus(
    reads: FrameScoreRead[],
    attempted: number,
  ): AgentScoreResult | null {
    const buckets = new Map<
      string,
      {
        homeScore: number;
        awayScore: number;
        count: number;
        fullTimeBannerCount: number;
        postMatchCount: number;
        stoppageTimeCount: number;
        totalConfidence: number;
        /** Latest VOD offset (seconds) at which this score was read. */
        maxOffsetSec: number;
        bucketScore: number;
      }
    >();

    const globalMaxOffset = reads.reduce((m, r) => Math.max(m, r.offsetSec), 0);

    for (const r of reads) {
      const key = `${r.homeScore}-${r.awayScore}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.count++;
        if (r.fullTimeBannerDetected) existing.fullTimeBannerCount++;
        if (r.isPostMatch) existing.postMatchCount++;
        if (r.isStoppageTime) existing.stoppageTimeCount++;
        existing.totalConfidence += r.confidence;
        if (r.offsetSec > existing.maxOffsetSec) existing.maxOffsetSec = r.offsetSec;
      } else {
        buckets.set(key, {
          homeScore: r.homeScore,
          awayScore: r.awayScore,
          count: 1,
          fullTimeBannerCount: r.fullTimeBannerDetected ? 1 : 0,
          postMatchCount: r.isPostMatch ? 1 : 0,
          stoppageTimeCount: r.isStoppageTime ? 1 : 0,
          totalConfidence: r.confidence,
          maxOffsetSec: r.offsetSec,
          bucketScore: 0,
        });
      }
    }

    const ranked = Array.from(buckets.values())
      .map((bucket) => {
        const avgConfidence =
          bucket.count > 0 ? bucket.totalConfidence / bucket.count : 0;
        // Normalise the latest timestamp of this bucket (0–1) relative to all reads.
        // This makes later-seen scores slightly preferred over earlier ones — important
        // for stoppage time where the score may still be changing.
        const latestOffsetNorm =
          globalMaxOffset > 0 ? bucket.maxOffsetSec / globalMaxOffset : 0;
        return {
          ...bucket,
          bucketScore:
            bucket.count * 1.0 +
            bucket.fullTimeBannerCount * 3.0 +
            bucket.postMatchCount * 2.0 +
            bucket.stoppageTimeCount * 1.5 +
            avgConfidence * 1.5 +
            latestOffsetNorm * 2.0, // favour the score last seen at the latest timestamp
        };
      })
      .sort((a, b) => {
        if (b.bucketScore !== a.bucketScore) {
          return b.bucketScore - a.bucketScore;
        }
        // Tie-break 1: prefer whichever score was seen latest
        if (b.maxOffsetSec !== a.maxOffsetSec) {
          return b.maxOffsetSec - a.maxOffsetSec;
        }
        if (b.fullTimeBannerCount !== a.fullTimeBannerCount) {
          return b.fullTimeBannerCount - a.fullTimeBannerCount;
        }
        return b.count - a.count;
      });

    const best = ranked[0] ?? null;
    if (!best) return null;

    const runnerUpCount = ranked[1]?.count ?? 0;
    const dominantShare = reads.length > 0 ? best.count / reads.length : 0;
    const hasFullTimeBanner = best.fullTimeBannerCount > 0;
    const hasPostMatchFrame = best.postMatchCount > 0;
    const hasStoppageFrame = best.stoppageTimeCount > 0;
    // A single FT-banner frame is strong enough evidence on its own.
    // For other sources we need at least 2 reads and a majority share.
    // dominantShare threshold lowered from 0.6 → 0.5 to align with the early-exit gate (0.55).
    const reliableForSelection =
      (best.count >= 1 && hasFullTimeBanner) ||
      (best.count >= 2 &&
        (hasPostMatchFrame ||
          hasStoppageFrame ||
          dominantShare >= 0.5)) ||
      (best.count >= 3 && dominantShare >= 0.4);

    // Confidence formula: base is dominantShare contribution, bonuses for signal quality and
    // read count.  Previous formula capped at 0.5 without a banner which blocked the agent
    // from ever meeting minConf=0.6 on HUD_CONSENSUS reads — fixed by adding a count bonus.
    const confidence = Math.max(
      0,
      Math.min(
        1,
        dominantShare * 0.5 +
          (hasFullTimeBanner ? 0.3 : 0) +
          (hasPostMatchFrame ? 0.2 : 0) +
          (hasStoppageFrame ? 0.1 : 0) +
          (best.count >= 2 ? 0.1 : 0) +  // bonus: multiple consistent reads
          (best.count >= 4 ? 0.05 : 0),   // extra bonus: strong consensus
      ),
    );

    let source: AgentScoreResult['source'] = 'HUD_CONSENSUS';
    if (hasFullTimeBanner) {
      source = 'FULL_TIME_BANNER';
    } else if (hasPostMatchFrame) {
      source = 'POST_MATCH_SCREEN';
    }

    this.logger.debug(
      `Consensus buckets (best maxOffset=${best.maxOffsetSec}s globalMax=${globalMaxOffset}s): ` +
        ranked.map((b) => `${b.homeScore}-${b.awayScore}(n=${b.count},max=${b.maxOffsetSec}s,score=${b.bucketScore.toFixed(2)})`).join(' '),
    );

    return {
      homeScore: best.homeScore,
      awayScore: best.awayScore,
      confidence,
      source,
      supportCount: best.count,
      dominantShare,
      runnerUpCount,
      reliableForSelection,
      samplesAttempted: attempted,
      samplesSucceeded: reads.length,
    };
  }
}
