/** How many minutes before scheduled kickoff players can open / join the match room. */
export const MATCH_ROOM_JOIN_WINDOW_MINUTES = 10;

/** Minutes after max(kickoff, room created) before a WAITING room is resolved as forfeit. Configurable via env. */
export const FORFEIT_WINDOW_MINUTES = parseInt(process.env.FORFEIT_WINDOW_MINUTES ?? '30', 10);

/**
 * Disconnects reported within this many minutes of `matchStartedAt` are still
 * eligible for a player-driven outcome (replay, reschedule, or manual review).
 * Past this threshold, the match has effectively been played and the platform
 * commits to deriving a final score from VOD/OCD analysis (with manual review
 * as a fallback when the automation isn't confident).
 *
 * 70 minutes mirrors a realistic full FC competitive game including stream
 * setup overhead, half-time, and stoppage time — see Phase 5 of the player
 * feedback plan. Configurable via env so we can tune per league type later.
 */
export const DISCONNECT_REGULATION_THRESHOLD_MINUTES = parseInt(
  process.env.DISCONNECT_REGULATION_THRESHOLD_MINUTES ?? '70',
  10,
);
