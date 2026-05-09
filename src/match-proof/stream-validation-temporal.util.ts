/**
 * Match-window checks for stream/VOD metadata vs room kickoff/end.
 * Extracted for unit testing and reuse from {@link StreamValidationService}.
 */

export type TemporalStreamInput = {
  isLive?: boolean;
  startedAt: Date | null;
  endedAt: Date | null;
  /** Twitch Helix video duration in seconds (from `duration` field). */
  durationSec?: number | null;
};

const DEFAULT_START_GRACE_MS = 5 * 60 * 1000;
const DEFAULT_EARLY_END_MS = 2 * 60 * 1000;
/** Reject archives that started long before kickoff (catches unrelated past broadcasts). */
const DEFAULT_PRE_START_GRACE_MS = 3 * 60 * 60 * 1000;
const DEFAULT_POST_END_GRACE_MS = 5 * 60 * 1000;
const DEFAULT_OVERLAP_MIN_FRACTION = 0.8;

/**
 * Parse Twitch Helix `duration` (e.g. "3h44m21s", "45m", "32s").
 */
export function parseTwitchHelixDuration(
  duration: string | null | undefined,
): number | null {
  if (!duration || typeof duration !== 'string') return null;
  let sec = 0;
  const h = duration.match(/(\d+)h/i);
  const m = duration.match(/(\d+)m/i);
  const s = duration.match(/(\d+)s/i);
  if (h) sec += parseInt(h[1]!, 10) * 3600;
  if (m) sec += parseInt(m[1]!, 10) * 60;
  if (s) sec += parseInt(s[1]!, 10);
  return sec > 0 ? sec : null;
}

/**
 * YouTube Data API `contentDetails.duration` (ISO 8601), e.g. PT1H2M10S, PT45M, PT32S.
 */
export function parseYoutubeIso8601Duration(
  iso: string | null | undefined,
): number | null {
  if (!iso || typeof iso !== 'string' || !iso.startsWith('PT')) return null;
  const h = iso.match(/(\d+)H/i);
  const m = iso.match(/(\d+)M/i);
  const s = iso.match(/(\d+)S/i);
  let sec = 0;
  if (h) sec += parseInt(h[1]!, 10) * 3600;
  if (m) sec += parseInt(m[1]!, 10) * 60;
  if (s) sec += parseInt(s[1]!, 10);
  return sec > 0 ? sec : null;
}

export function computeEffectiveStreamEndUtcMs(
  input: TemporalStreamInput,
): number | null {
  if (input.endedAt) return input.endedAt.getTime();
  if (
    input.startedAt &&
    input.durationSec != null &&
    input.durationSec > 0
  ) {
    return input.startedAt.getTime() + input.durationSec * 1000;
  }
  return null;
}

export function performMatchWindowTemporalValidation(
  metadata: TemporalStreamInput,
  matchStartedAt: Date | null,
  matchEndedAt: Date | null,
  opts?: {
    startGraceMs?: number;
    earlyEndMs?: number;
    preStartGraceMs?: number;
    postEndGraceMs?: number;
    overlapMinFraction?: number;
  },
): string | undefined {
  if (!matchStartedAt || !matchEndedAt) return 'Match timing unavailable';
  if (!metadata.startedAt) return 'Stream start time unknown';

  const startGraceMs = opts?.startGraceMs ?? DEFAULT_START_GRACE_MS;
  const earlyEndMs = opts?.earlyEndMs ?? DEFAULT_EARLY_END_MS;
  const preStartGraceMs = opts?.preStartGraceMs ?? DEFAULT_PRE_START_GRACE_MS;
  const postEndGraceMs = opts?.postEndGraceMs ?? DEFAULT_POST_END_GRACE_MS;
  const overlapMinFraction =
    opts?.overlapMinFraction ?? DEFAULT_OVERLAP_MIN_FRACTION;

  const matchStart = matchStartedAt.getTime();
  const matchEnd = matchEndedAt.getTime();
  const matchDur = matchEnd - matchStart;
  const streamStart = metadata.startedAt.getTime();

  if (metadata.isLive) {
    if (streamStart > matchStart + startGraceMs) {
      return 'Stream started too late (must start within 5 minutes of match start)';
    }
    if (streamStart < matchStart - preStartGraceMs) {
      return 'Broadcast started too long before this match — not from this session';
    }
    return undefined;
  }

  if (streamStart > matchStart + startGraceMs) {
    return 'Stream started too late (must start within 5 minutes of match start)';
  }

  if (streamStart < matchStart - preStartGraceMs) {
    return 'Broadcast started too long before this match — not from this session';
  }

  if (streamStart > matchEnd + postEndGraceMs) {
    return 'Broadcast started after this match ended';
  }

  const effectiveEndMs = computeEffectiveStreamEndUtcMs(metadata);

  if (effectiveEndMs == null) {
    return 'Cannot verify stream covers this match (no end time or duration)';
  }

  if (effectiveEndMs < matchEnd - earlyEndMs) {
    return 'Stream ended too early (must continue until at least 2 minutes before match end)';
  }

  if (matchDur <= 0) return undefined;

  const overlapStart = Math.max(streamStart, matchStart);
  const overlapEnd = Math.min(effectiveEndMs, matchEnd);
  const overlap = Math.max(0, overlapEnd - overlapStart);
  if (overlap / matchDur < overlapMinFraction) {
    return 'Stream overlap with match duration is less than 80%';
  }

  return undefined;
}

/**
 * Coarse interval overlap for picking a VOD/archive (not identical to validation rules).
 * Archives must extend past nominal kickoff; otherwise unrelated earlier broadcasts inside the
 * pre-kick buffer (e.g. a 2h segment ending 1h before the match) would still intersect.
 */
export function streamMetadataOverlapsMatchWindow(
  m: TemporalStreamInput & { isLive?: boolean },
  matchStartedAt: Date,
  matchEndedAt: Date,
  buffers?: { preMs?: number; postMs?: number },
): boolean {
  const preMs = buffers?.preMs ?? 3 * 60 * 60 * 1000;
  const postMs = buffers?.postMs ?? 5 * 60 * 1000;
  const matchStart = matchStartedAt.getTime();
  const winStart = matchStart - preMs;
  const winEnd = matchEndedAt.getTime() + postMs;
  if (!m.startedAt) return false;
  const s = m.startedAt.getTime();
  if (m.isLive) {
    return s < winEnd && s > winStart - 24 * 60 * 60 * 1000;
  }
  const endMs = computeEffectiveStreamEndUtcMs({
    isLive: false,
    startedAt: m.startedAt,
    endedAt: m.endedAt ?? null,
    durationSec: m.durationSec,
  });
  if (endMs == null) return false;
  if (!(s < winEnd && endMs > winStart)) return false;
  return endMs > matchStart;
}
