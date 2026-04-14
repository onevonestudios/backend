export interface ScoreTimelinePoint {
  offsetMs: number;
  homeScore: number;
  awayScore: number;
}

export interface MonotonicityResult {
  ok: boolean;
  violations: string[];
}

export interface TimelineFinalScoreResult {
  finalScores: { homeScore: number; awayScore: number } | null;
  reliableForSelection: boolean;
  reason:
    | 'EMPTY'
    | 'MONOTONIC_RUNNING_MAX'
    | 'STABLE_SUFFIX_CONSENSUS'
    | 'UNRELIABLE';
  supportCount: number;
  dominantShare: number;
  consideredSampleCount: number;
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

function sortTimelinePoints(
  points: ScoreTimelinePoint[],
): ScoreTimelinePoint[] {
  return [...points].sort((a, b) => a.offsetMs - b.offsetMs);
}

function totalGoals(point: ScoreTimelinePoint): number {
  return point.homeScore + point.awayScore;
}

function formatScore(point: ScoreTimelinePoint): string {
  return `${point.homeScore}-${point.awayScore}`;
}

/**
 * Max combined goals (home+away) that can realistically appear in the first
 * N seconds of a football match. Any OCR read above this in the opening window
 * is almost certainly a pre-match screen, menu, or previous-game result overlay.
 */
const EARLY_WINDOW_MS = 60_000;
const EARLY_MAX_TOTAL_GOALS = 2;
const SPIKE_SIDE_MARGIN = 1;
const SPIKE_TOTAL_MARGIN = 2;

function maxAllowedCombinedJump(deltaMs: number): number {
  if (deltaMs <= 45_000) return 3;
  if (deltaMs <= 90_000) return 4;
  if (deltaMs <= 180_000) return 5;
  return 6;
}

function maxAllowedSingleSideJump(deltaMs: number): number {
  if (deltaMs <= 45_000) return 2;
  if (deltaMs <= 90_000) return 3;
  if (deltaMs <= 180_000) return 4;
  return 5;
}

export interface SanitizeTimelineResult {
  points: ScoreTimelinePoint[];
  droppedCount: number;
  droppedSamples: Array<{
    matchRelativeSec: number;
    homeScore: number;
    awayScore: number;
    reason: string;
  }>;
}

/**
 * Drop samples that are implausible given their position in the match.
 * - First ~60s: score must be near 0-0 (just kicked off).
 * - Any point where both scores suddenly spike far above the running max of
 *   the surrounding window is likely OCR noise (not implemented yet, only early filter).
 *
 * Call **after** alignment (offsetMs is match-relative).
 */
export function sanitizeTimeline(
  points: ScoreTimelinePoint[],
): SanitizeTimelineResult {
  const sorted = sortTimelinePoints(points);
  const kept: ScoreTimelinePoint[] = [];
  const droppedSamples: SanitizeTimelineResult['droppedSamples'] = [];

  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i]!;
    const prevRaw = i > 0 ? sorted[i - 1]! : null;
    const nextRaw = i < sorted.length - 1 ? sorted[i + 1]! : null;

    if (p.offsetMs <= EARLY_WINDOW_MS && totalGoals(p) > EARLY_MAX_TOTAL_GOALS) {
      droppedSamples.push({
        matchRelativeSec: Math.round(p.offsetMs / 1000),
        homeScore: p.homeScore,
        awayScore: p.awayScore,
        reason: `implausible score ${p.homeScore}-${p.awayScore} within first ${EARLY_WINDOW_MS / 1000}s`,
      });
      continue;
    }

    const prevKept = kept.length > 0 ? kept[kept.length - 1]! : null;
    if (prevKept) {
      const deltaMs = Math.max(0, p.offsetMs - prevKept.offsetMs);
      const homeJump = Math.max(0, p.homeScore - prevKept.homeScore);
      const awayJump = Math.max(0, p.awayScore - prevKept.awayScore);
      const combinedJump = homeJump + awayJump;
      if (
        homeJump > maxAllowedSingleSideJump(deltaMs) ||
        awayJump > maxAllowedSingleSideJump(deltaMs) ||
        combinedJump > maxAllowedCombinedJump(deltaMs)
      ) {
        droppedSamples.push({
          matchRelativeSec: Math.round(p.offsetMs / 1000),
          homeScore: p.homeScore,
          awayScore: p.awayScore,
          reason: `implausible jump from ${formatScore(prevKept)} to ${formatScore(p)} over ${Math.round(deltaMs / 1000)}s`,
        });
        continue;
      }
    }

    if (prevRaw && nextRaw) {
      const homeIsolatedSpike =
        p.homeScore >
        Math.max(prevRaw.homeScore, nextRaw.homeScore) + SPIKE_SIDE_MARGIN;
      const awayIsolatedSpike =
        p.awayScore >
        Math.max(prevRaw.awayScore, nextRaw.awayScore) + SPIKE_SIDE_MARGIN;
      const totalIsolatedSpike =
        totalGoals(p) >
        Math.max(totalGoals(prevRaw), totalGoals(nextRaw)) + SPIKE_TOTAL_MARGIN;

      if (homeIsolatedSpike || awayIsolatedSpike || totalIsolatedSpike) {
        droppedSamples.push({
          matchRelativeSec: Math.round(p.offsetMs / 1000),
          homeScore: p.homeScore,
          awayScore: p.awayScore,
          reason: `isolated spike between ${formatScore(prevRaw)} and ${formatScore(nextRaw)}`,
        });
        continue;
      }
    }

    kept.push(p);
  }

  return { points: kept, droppedCount: droppedSamples.length, droppedSamples };
}

/**
 * Last timeline sample only (chronological). Fragile when final-frame OCR glitches low;
 * prefer {@link finalScoresFromTimeline} for match result.
 */
export function lastRawSampleScoresFromTimeline(
  points: ScoreTimelinePoint[],
): { homeScore: number; awayScore: number } | null {
  if (points.length === 0) return null;
  const sorted = sortTimelinePoints(points);
  const last = sorted[sorted.length - 1];
  return { homeScore: last.homeScore, awayScore: last.awayScore };
}

/**
 * Final broadcast HUD from the sanitized timeline: time-ordered running maximum per side.
 * The input should already have isolated spikes removed so a single OCR outlier does not
 * permanently inflate the final score.
 */
export function finalScoresFromTimeline(
  points: ScoreTimelinePoint[],
): { homeScore: number; awayScore: number } | null {
  if (points.length === 0) return null;
  const sorted = sortTimelinePoints(points);
  let home = sorted[0].homeScore;
  let away = sorted[0].awayScore;
  for (let i = 1; i < sorted.length; i++) {
    home = Math.max(home, sorted[i].homeScore);
    away = Math.max(away, sorted[i].awayScore);
  }
  return { homeScore: home, awayScore: away };
}

export function selectReliableFinalScoresFromTimeline(
  points: ScoreTimelinePoint[],
): TimelineFinalScoreResult {
  if (points.length === 0) {
    return {
      finalScores: null,
      reliableForSelection: false,
      reason: 'EMPTY',
      supportCount: 0,
      dominantShare: 0,
      consideredSampleCount: 0,
    };
  }

  const sorted = sortTimelinePoints(points);
  const mono = evaluateScoreMonotonicity(sorted, 0);
  const runningMax = finalScoresFromTimeline(sorted);
  if (mono.ok && runningMax && sorted.length >= 4) {
    return {
      finalScores: runningMax,
      reliableForSelection: true,
      reason: 'MONOTONIC_RUNNING_MAX',
      supportCount: sorted.length,
      dominantShare: 1,
      consideredSampleCount: sorted.length,
    };
  }

  const lastOffsetMs = sorted[sorted.length - 1]!.offsetMs;
  const suffixWindowStartMs = Math.max(0, lastOffsetMs - 240_000);
  const suffix = sorted.filter((point) => point.offsetMs >= suffixWindowStartMs);
  const considered = suffix.length >= 3 ? suffix : sorted.slice(-4);

  const buckets = new Map<
    string,
    {
      homeScore: number;
      awayScore: number;
      count: number;
      latestOffsetMs: number;
    }
  >();

  for (const point of considered) {
    const key = formatScore(point);
    const existing = buckets.get(key);
    if (existing) {
      existing.count += 1;
      existing.latestOffsetMs = Math.max(existing.latestOffsetMs, point.offsetMs);
    } else {
      buckets.set(key, {
        homeScore: point.homeScore,
        awayScore: point.awayScore,
        count: 1,
        latestOffsetMs: point.offsetMs,
      });
    }
  }

  const ranked = Array.from(buckets.values()).sort((a, b) => {
    if (b.count !== a.count) {
      return b.count - a.count;
    }
    return b.latestOffsetMs - a.latestOffsetMs;
  });

  const best = ranked[0] ?? null;
  if (!best) {
    return {
      finalScores: null,
      reliableForSelection: false,
      reason: 'UNRELIABLE',
      supportCount: 0,
      dominantShare: 0,
      consideredSampleCount: considered.length,
    };
  }

  const dominantShare = considered.length > 0 ? best.count / considered.length : 0;
  if (best.count >= 2 && dominantShare >= 0.5) {
    return {
      finalScores: {
        homeScore: best.homeScore,
        awayScore: best.awayScore,
      },
      reliableForSelection: true,
      reason: 'STABLE_SUFFIX_CONSENSUS',
      supportCount: best.count,
      dominantShare,
      consideredSampleCount: considered.length,
    };
  }

  return {
    finalScores: null,
    reliableForSelection: false,
    reason: 'UNRELIABLE',
    supportCount: best.count,
    dominantShare,
    consideredSampleCount: considered.length,
  };
}

const DEFAULT_BASE_INTERVAL_SEC = 30;
const MAX_BASE_SAMPLES = 40;

/**
 * Offsets (seconds into VOD) for score OCR: baseline grid, denser in the last 5 minutes,
 * and extra samples around half-time. Wider `baseIntervalSec` (e.g. 45) reduces ffmpeg work.
 */
export function collectVodSampleOffsets(
  durationSec: number,
  baseIntervalSec = DEFAULT_BASE_INTERVAL_SEC,
): number[] {
  const d = Math.max(0, durationSec);
  const base = Math.max(
    15,
    Math.min(120, Number.isFinite(baseIntervalSec) ? baseIntervalSec : DEFAULT_BASE_INTERVAL_SEC),
  );
  const maxBase = Math.min(Math.max(d, base), base * MAX_BASE_SAMPLES);
  const offsets = new Set<number>();
  for (let t = 0; t <= maxBase; t += base) {
    offsets.add(t);
  }
  const last5Start = Math.max(0, d - 300);
  for (let t = last5Start; t <= d; t += base) {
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
 * Shift timeline so `offsetMs` is match-relative: subtract seconds from VOD t=0 to kickoff.
 * Expects each point's `offsetMs` to be **milliseconds from VOD t=0** (e.g. from {@link buildScoreTimelineFromVod}).
 */
export function alignTimelineToVodKickoffOffsetSec(
  points: ScoreTimelinePoint[],
  vodKickoffOffsetSec: number,
): ScoreTimelinePoint[] {
  const ms = Math.round(Math.max(0, vodKickoffOffsetSec) * 1000);
  return points.map((p) => ({
    ...p,
    offsetMs: Math.max(0, p.offsetMs - ms),
  }));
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
  const sec = vodKickoffOffsetSecFromStream(streamStartedAt, matchStartedAt);
  return alignTimelineToVodKickoffOffsetSec(points, sec);
}
