-- Adds the MATCH_ROOM_OPPONENT_NUDGE NotificationType used by the in-room
-- "Nudge opponent" action. Idempotent so it's safe on environments that
-- already have the value (e.g. fresh dev DBs).
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'MATCH_ROOM_OPPONENT_NUDGE';
