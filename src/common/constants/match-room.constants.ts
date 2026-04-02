/** How many minutes before scheduled kickoff players can open / join the match room. */
export const MATCH_ROOM_JOIN_WINDOW_MINUTES = 10;

/** Minutes after max(kickoff, room created) before a WAITING room is resolved as forfeit. Configurable via env. */
export const FORFEIT_WINDOW_MINUTES = parseInt(process.env.FORFEIT_WINDOW_MINUTES ?? '15', 10);
