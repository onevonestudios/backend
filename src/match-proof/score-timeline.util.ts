export interface ScoreTimelinePoint {
  offsetMs: number;
  homeScore: number;
  awayScore: number;
}

export interface MonotonicityResult {
  ok: boolean;
  violations: string[];
}

/**
 * FC scores should not decrease per side except brief glitches (replay/pause).
 * Allows up to `maxSingleDrops` total backward steps before failing.
 */
export function evaluateScoreMonotonicity(
  points: ScoreTimelinePoint[],
  maxSingleDrops = 3,
): MonotonicityResult {
  const violations: string[] = [];
  if (points.length < 2) {
    return { ok: true, violations: [] };
  }
  const sorted = [...points].sort((a, b) => a.offsetMs - b.offsetMs);
  let drops = 0;
  let prevH = sorted[0].homeScore;
  let prevA = sorted[0].awayScore;
  for (let i = 1; i < sorted.length; i++) {
    const { homeScore: h, awayScore: a, offsetMs } = sorted[i];
    if (h < prevH || a < prevA) {
      drops++;
      violations.push(
        `Score decreased at ${offsetMs}ms: ${prevH}-${prevA} -> ${h}-${a}`,
      );
    }
    prevH = Math.max(prevH, h);
    prevA = Math.max(prevA, a);
  }
  return { ok: drops <= maxSingleDrops, violations };
}

export function finalScoresFromTimeline(
  points: ScoreTimelinePoint[],
): { homeScore: number; awayScore: number } | null {
  if (points.length === 0) return null;
  const sorted = [...points].sort((a, b) => a.offsetMs - b.offsetMs);
  const last = sorted[sorted.length - 1];
  return { homeScore: last.homeScore, awayScore: last.awayScore };
}

const BASE_INTERVAL_SEC = 30;
const MAX_BASE_SAMPLES = 40;

/**
 * Offsets (seconds into VOD) for score OCR: baseline every 30s, denser in the last 5 minutes,
 * and extra samples around half-time.
 */
export function collectVodSampleOffsets(durationSec: number): number[] {
  const d = Math.max(0, durationSec);
  const maxBase = Math.min(
    Math.max(d, BASE_INTERVAL_SEC),
    BASE_INTERVAL_SEC * MAX_BASE_SAMPLES,
  );
  const offsets = new Set<number>();
  for (let t = 0; t <= maxBase; t += BASE_INTERVAL_SEC) {
    offsets.add(t);
  }
  const last5Start = Math.max(0, d - 300);
  for (let t = last5Start; t <= d; t += 30) {
    offsets.add(Math.min(Math.floor(t), d));
  }
  const ht = d / 2;
  for (const delta of [-90, -60, -30, 0, 30, 60, 90]) {
    const t = Math.round(ht + delta);
    if (t >= 0 && t <= d) offsets.add(t);
  }
  return Array.from(offsets).sort((a, b) => a - b);
}

/**
 * Seconds into the VOD where the in-room match kickoff occurs (stream went live before match).
 * FFmpeg seeks for "match second t" should use `vodKickoffOffsetSec + t`.
 */
export function vodKickoffOffsetSecFromStream(
  streamStartedAt: Date | null | undefined,
  matchStartedAt: Date | null | undefined,
): number {
  if (!streamStartedAt || !matchStartedAt) return 0;
  return Math.max(
    0,
    (matchStartedAt.getTime() - streamStartedAt.getTime()) / 1000,
  );
}

/** Downsample sorted VOD-relative sample offsets to cap ffmpeg work (keeps first/last and spreads middle). */
export function capVodSampleOffsets(offsets: number[], maxSamples: number): number[] {
  if (offsets.length <= maxSamples) return offsets;
  const n = offsets.length;
  const picked = new Set<number>();
  for (let j = 0; j < maxSamples; j++) {
    const idx = Math.round((j * (n - 1)) / Math.max(1, maxSamples - 1));
    picked.add(offsets[idx]!);
  }
  return Array.from(picked).sort((a, b) => a - b);
}

/**
 * Shift timeline so `offsetMs` is relative to match kickoff (not VOD t=0), when stream start is known.
 * Expects `offsetMs` to be **milliseconds from VOD t=0** for each sample (before alignment).
 */
export function alignTimelineToMatchKickoff(
  points: ScoreTimelinePoint[],
  streamStartedAt: Date | null | undefined,
  matchStartedAt: Date | null | undefined,
): ScoreTimelinePoint[] {
  if (!streamStartedAt || !matchStartedAt) return points;
  const kickoffDelayMs = matchStartedAt.getTime() - streamStartedAt.getTime();
  return points.map((p) => ({
    ...p,
    offsetMs: Math.max(0, p.offsetMs - kickoffDelayMs),
  }));
}
