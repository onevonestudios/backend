-- Persist whether live stream title contained room/verification token at kickoff (optional-title risk signal).
ALTER TABLE "match_rooms" ADD COLUMN "kickoffStreamTitleHadToken" BOOLEAN;
