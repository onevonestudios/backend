import * as levenshtein from 'fast-levenshtein';

/**
 * Map declared HOME/AWAY in the room to scoreboard left=home, right=away (typical FC layout).
 */
export function resolveHomeAwayUserIds(
  player1Id: string,
  player2Id: string,
  p1Side: string | null | undefined,
  p2Side: string | null | undefined,
): { homeUserId: string | null; awayUserId: string | null } {
  if (p1Side === 'HOME') {
    return { homeUserId: player1Id, awayUserId: player2Id };
  }
  if (p1Side === 'AWAY') {
    return { homeUserId: player2Id, awayUserId: player1Id };
  }
  if (p2Side === 'HOME') {
    return { homeUserId: player2Id, awayUserId: player1Id };
  }
  if (p2Side === 'AWAY') {
    return { homeUserId: player1Id, awayUserId: player2Id };
  }
  return { homeUserId: null, awayUserId: null };
}

export type VodScoreMatchDetail = {
  matches: boolean;
  mode: 'SIDE_MAPPED' | 'SIDE_UNKNOWN_EITHER_ORDER';
  /** When {@link mode} is SIDE_MAPPED: HUD home column should equal this. */
  expectedHudHome: number | null;
  /** When {@link mode} is SIDE_MAPPED: HUD away column should equal this. */
  expectedHudAway: number | null;
};

/**
 * VOD / scoreboard OCR returns **broadcast** home vs away (typical HUD left=home, right=away).
 * Room live scores are **player1 vs player2**. Compare only after mapping sides.
 */
export function vodBroadcastScoresMatchRoomLive(
  broadcastHome: number,
  broadcastAway: number,
  livePlayer1Score: number,
  livePlayer2Score: number,
  player1Id: string,
  player2Id: string,
  player1Side: string | null | undefined,
  player2Side: string | null | undefined,
): VodScoreMatchDetail {
  const { homeUserId, awayUserId } = resolveHomeAwayUserIds(
    player1Id,
    player2Id,
    player1Side,
    player2Side,
  );

  if (homeUserId && awayUserId) {
    const expectedHudHome =
      homeUserId === player1Id ? livePlayer1Score : livePlayer2Score;
    const expectedHudAway =
      awayUserId === player1Id ? livePlayer1Score : livePlayer2Score;
    return {
      matches:
        broadcastHome === expectedHudHome &&
        broadcastAway === expectedHudAway,
      mode: 'SIDE_MAPPED',
      expectedHudHome,
      expectedHudAway,
    };
  }

  const eitherOrder =
    (broadcastHome === livePlayer1Score &&
      broadcastAway === livePlayer2Score) ||
    (broadcastHome === livePlayer2Score &&
      broadcastAway === livePlayer1Score);

  return {
    matches: eitherOrder,
    mode: 'SIDE_UNKNOWN_EITHER_ORDER',
    expectedHudHome: null,
    expectedHudAway: null,
  };
}

/**
 * Map broadcast HUD (home vs away) to fixture P1/P2 scores. Requires both players to have
 * set HOME/AWAY so we know which column belongs to which user.
 */
export function vodBroadcastToPlayerScores(
  broadcastHome: number,
  broadcastAway: number,
  player1Id: string,
  player2Id: string,
  player1Side: string | null | undefined,
  player2Side: string | null | undefined,
): { player1Score: number; player2Score: number } | null {
  const { homeUserId, awayUserId } = resolveHomeAwayUserIds(
    player1Id,
    player2Id,
    player1Side,
    player2Side,
  );
  if (!homeUserId || !awayUserId) {
    return null;
  }
  const player1Score =
    homeUserId === player1Id ? broadcastHome : broadcastAway;
  const player2Score =
    homeUserId === player2Id ? broadcastHome : broadcastAway;
  return { player1Score, player2Score };
}

function normalizeId(s: string): string {
  return s.replace(/[\s#]/g, '').toUpperCase();
}

function tokenMatchesAnyPool(token: string, pool: string[]): boolean {
  const t = normalizeId(token);
  if (t.length < 4) return false;
  for (const raw of pool) {
    const id = normalizeId(raw);
    if (id.length < 3) continue;
    if (t.includes(id) || id.includes(t)) return true;
    const maxLen = Math.max(t.length, id.length);
    if (maxLen <= 16 && levenshtein.get(t, id) <= 3) return true;
  }
  return false;
}

/**
 * True when OCR picked up a strong gamertag-like token that does not match any linked platform id.
 */
export function overheadNameplateLikelyForeign(
  ocr: string | null | undefined,
  platformIds: string[],
): boolean {
  if (!ocr || platformIds.length === 0) return false;
  const pool = platformIds.map((x) => x.trim()).filter((x) => x.length >= 3);
  if (pool.length === 0) return false;
  const tokens = ocr.match(/[A-Za-z0-9][A-Za-z0-9_-]{5,24}/g) ?? [];
  for (const tok of tokens) {
    if (tokenMatchesAnyPool(tok, pool)) continue;
    return true;
  }
  return false;
}
