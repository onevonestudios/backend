-- Optional admin/client override: seconds from VOD t=0 to match kickoff (replaces API delta + optional scan when set).
ALTER TABLE "match_streams" ADD COLUMN "vodKickoffOffsetOverrideSec" INTEGER;
