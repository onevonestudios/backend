export const MATCH_ROOM_FEEDBACK_QUICK_TAGS = [
  'stream_setup',
  'match_room_ui',
  'latency',
  'proof_flow',
  'notifications',
  'fair_play',
] as const;

export type MatchRoomFeedbackQuickTag = (typeof MATCH_ROOM_FEEDBACK_QUICK_TAGS)[number];
