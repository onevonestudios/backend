import {
  computeEffectiveStreamEndUtcMs,
  type TemporalStreamInput,
} from './stream-validation-temporal.util';

const MINUTE = 60_000;

// The room closes on score submission, not necessarily at the final whistle.
// Require actual full-time footage in evaluateMobileRead, not a fixed end grace.
export function validateMobileWindow(
  stream: TemporalStreamInput,
  start: Date | null,
  end: Date | null,
): string | undefined {
  if (!start || !end || !(+end > +start)) return 'Match timing unavailable';
  if (!stream.startedAt || !Number.isFinite(+stream.startedAt)) return 'Stream start time unknown';
  const delay = +stream.startedAt - +start;
  if (delay < -180 * MINUTE) return 'Broadcast started too long before this match — not from this session';
  if (delay > 15 * MINUTE) return 'Stream started too late (must start within 15 minutes of match start)';
  if (+stream.startedAt >= +end) return 'Broadcast started after this match ended';
  if (stream.isLive) return;
  const finish = computeEffectiveStreamEndUtcMs(stream);
  if (finish == null || !Number.isFinite(finish) || finish <= +stream.startedAt)
    return 'Cannot verify stream covers this match (no end time or duration)';
  const overlap = Math.min(finish, +end) - Math.max(+stream.startedAt, +start);
  if (overlap < (+end - +start) * 0.5)
    return 'Stream overlap with match duration is less than 50%';
}

/** VOD-relative seconds. A late archive has no footage before its first frame. */
export function mobileSampleWindow(
  start: Date,
  end: Date,
  archiveStart: Date,
  archiveEnd: Date | null,
  override: number | null,
) {
  const origin = override ?? (+start - +archiveStart) / 1000;
  const kickoff = Math.max(0, origin);
  const roomEnd = origin + (+end - +start) / 1000;
  const recordingEnd = archiveEnd ? (+archiveEnd - +archiveStart) / 1000 : Infinity;
  const duration = Math.floor(Math.min(roomEnd, recordingEnd) - kickoff);
  if (!(duration > 0)) throw new Error('MISSING_FOOTAGE');
  const samples = [
    0, 8, 20,
    // Capture opening play after team selection/loading, within the 16-frame budget.
    ...[30, 40, 50, 60].filter(sec => sec < duration * 0.15),
    ...[0.15, 0.33, 0.55, 0.75, 0.9].map(p => Math.round(duration * p)),
    duration - 15, duration - 6, duration - 1, duration + 4,
  ];
  const offsets = [...new Set(samples)]
    .filter(sec => sec >= 0 && sec <= duration + 4 && kickoff + sec < recordingEnd)
    .sort((a, b) => a - b)
    .map(sec => kickoff + sec);
  return { kickoff, duration, offsets };
}
