import { Injectable, Logger } from '@nestjs/common';
import { ScoreScannerService } from '../score-scanner/score-scanner.service';
import { StreamContentAnalysisService } from './stream-content-analysis.service';
import { ConfigService } from '../config/config.service';

export interface AgentScoreResult {
  homeScore: number;
  awayScore: number;
  confidence: number;
  source: 'FULL_TIME_BANNER' | 'HUD_CONSENSUS' | 'POST_MATCH_SCREEN';
  samplesAttempted: number;
  samplesSucceeded: number;
}

/** Always includes frame counts; `scores` is null when agent is off or no OCR reads succeeded. */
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
  fullTimeBannerDetected: boolean;
  isPostMatch: boolean;
}

const END_OF_MATCH_WINDOW_SEC = 90;
const END_OF_MATCH_INTERVAL_SEC = 3;
const POST_MATCH_WINDOW_SEC = 45;
const POST_MATCH_INTERVAL_SEC = 5;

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
  ) {}

  /**
   * @param matchDurationSec - in-room match length (seconds).
   * @param vodKickoffOffsetSec - VOD time (seconds) where match kickoff occurs (stream go-live vs room kickoff).
   */
  async extractFinalScore(
    vodUrl: string,
    matchDurationSec: number,
    vodKickoffOffsetSec = 0,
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
    const offsets = this.buildAgentOffsets(matchDurationSec);
    const reads: FrameScoreRead[] = [];
    const attempted = offsets.length;
    const concurrency = this.configService.get('VOD_FFMPEG_EXTRACT_CONCURRENCY');

    for (let i = 0; i < offsets.length; i += concurrency) {
      const batch = offsets.slice(i, i + concurrency);
      const batchReads = await Promise.all(
        batch.map(async ({ offsetSec, isPostMatch }) => {
          try {
            const buf = await this.contentAnalysis.grabVodFrame(
              vodUrl,
              kickoff + offsetSec,
            );
            if (!buf) return null;

            const scan = await this.scoreScanner.getScoreFromScreenshot(
              buf,
              [],
              [],
            );
            if (
              !scan ||
              'failureReason' in scan ||
              typeof scan.player1Score !== 'number' ||
              typeof scan.player2Score !== 'number'
            ) {
              return null;
            }

            const fullTimeBannerDetected = await this.detectFullTimeBanner(buf);

            return {
              homeScore: scan.player1Score,
              awayScore: scan.player2Score,
              offsetSec,
              fullTimeBannerDetected,
              isPostMatch,
            } satisfies FrameScoreRead;
          } catch (err) {
            this.logger.debug(
              `Agent frame at ${offsetSec}s failed: ${err instanceof Error ? err.message : String(err)}`,
            );
            return null;
          }
        }),
      );
      for (const r of batchReads) {
        if (r) reads.push(r);
      }
    }

    if (reads.length === 0) {
      return {
        scores: null,
        samplesAttempted: attempted,
        samplesSucceeded: 0,
        agentDisabled: false,
      };
    }

    const scores = this.buildConsensus(reads, attempted);
    return {
      scores,
      samplesAttempted: attempted,
      samplesSucceeded: reads.length,
      agentDisabled: false,
    };
  }

  private buildAgentOffsets(
    durationSec: number,
  ): Array<{ offsetSec: number; isPostMatch: boolean }> {
    const offsets: Array<{ offsetSec: number; isPostMatch: boolean }> = [];
    const seen = new Set<number>();

    const endStart = Math.max(0, durationSec - END_OF_MATCH_WINDOW_SEC);
    for (
      let t = endStart;
      t <= durationSec;
      t += END_OF_MATCH_INTERVAL_SEC
    ) {
      const sec = Math.floor(t);
      if (!seen.has(sec)) {
        seen.add(sec);
        offsets.push({ offsetSec: sec, isPostMatch: false });
      }
    }

    for (
      let t = durationSec + POST_MATCH_INTERVAL_SEC;
      t <= durationSec + POST_MATCH_WINDOW_SEC;
      t += POST_MATCH_INTERVAL_SEC
    ) {
      const sec = Math.floor(t);
      if (!seen.has(sec)) {
        seen.add(sec);
        offsets.push({ offsetSec: sec, isPostMatch: true });
      }
    }

    return offsets;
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
      }
    >();

    for (const r of reads) {
      const key = `${r.homeScore}-${r.awayScore}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.count++;
        if (r.fullTimeBannerDetected) existing.fullTimeBannerCount++;
        if (r.isPostMatch) existing.postMatchCount++;
      } else {
        buckets.set(key, {
          homeScore: r.homeScore,
          awayScore: r.awayScore,
          count: 1,
          fullTimeBannerCount: r.fullTimeBannerDetected ? 1 : 0,
          postMatchCount: r.isPostMatch ? 1 : 0,
        });
      }
    }

    let best: (typeof buckets extends Map<string, infer V> ? V : never) | null =
      null;
    for (const bucket of Array.from(buckets.values())) {
      if (
        !best ||
        bucket.fullTimeBannerCount > best.fullTimeBannerCount ||
        (bucket.fullTimeBannerCount === best.fullTimeBannerCount &&
          bucket.count > best.count)
      ) {
        best = bucket;
      }
    }
    if (!best) return null;

    let confidence = best.count / attempted;

    if (best.fullTimeBannerCount > 0) confidence += 0.3;
    if (best.count >= 5) confidence += 0.2;
    if (best.postMatchCount > 0) confidence += 0.1;

    confidence = Math.min(1, confidence);

    let source: AgentScoreResult['source'] = 'HUD_CONSENSUS';
    if (best.fullTimeBannerCount > 0) {
      source = 'FULL_TIME_BANNER';
    } else if (best.postMatchCount > 0 && best.postMatchCount >= best.count / 2) {
      source = 'POST_MATCH_SCREEN';
    }

    return {
      homeScore: best.homeScore,
      awayScore: best.awayScore,
      confidence,
      source,
      samplesAttempted: attempted,
      samplesSucceeded: reads.length,
    };
  }
}
