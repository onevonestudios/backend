import type { MatchRoom, MatchStream } from '@prisma/client';
import { z } from 'zod';
import { mobileEvidence, mobileRead, reportConflict } from '../match-proof/mobile-vod.util';

type Room = MatchRoom & {
  streams: MatchStream[];
  vodAnalysisJobs: { status: string }[];
  match: { player1Id: string; player2Id: string };
};

const score = z.number().int().min(0).max(30);
const analysis = z.object({
  mobilePilot: z.literal(true),
  archiveId: z.string(),
  model: z.string(),
  reasonCodes: z.array(z.string()),
  dualStreamDivergent: z.boolean(),
  observations: mobileRead,
  evidenceOffsetsSec: z.array(z.number().nonnegative()),
  vodKickoffOffsetSec: z.number().nonnegative(),
  scoreTimelineSamples: z.array(z.object({
    offsetMs: z.number(),
    homeScore: score,
    awayScore: score,
  })),
});

function readArchive(stream: MatchStream) {
  const parsed = analysis.safeParse(stream.contentAnalysisSummary);
  if (!parsed.success || parsed.data.archiveId !== stream.streamId ||
      stream.validationStatus !== 'VALID' || stream.contentAnalysisStatus !== 'COMPLETED') return null;
  const summary = parsed.data;
  const read = summary.observations;
  const frames = [...read.frames].sort((a, b) => a.index - b.index);
  const finals = frames.filter(f => f.phase === 'FT');
  const final = finals.at(-1);
  const at = (index: number) => summary.evidenceOffsetsSec[index];
  const start = stream.streamStartedAt?.getTime() ?? NaN;
  const from = start + at(frames[0]?.index) * 1000;
  const to = start + at(final?.index ?? -1) * 1000;
  // Mobile timelines are already mapped to P1/P2, despite the legacy field names.
  // Match the explicit FT observation, never the room's live score or a player report.
  const point = final && summary.scoreTimelineSamples.find(p =>
    Math.abs(p.offsetMs - (at(final.index) - summary.vodKickoffOffsetSec) * 1000) < 1);
  const consistent = final && point &&
    finals.every(f => f.left === final.left && f.right === final.right) &&
    ((point.homeScore === final.left && point.awayScore === final.right) ||
      (point.homeScore === final.right && point.awayScore === final.left));
  return {
    from, to, model: summary.model, confidence: read.confidence,
    reasons: [...summary.reasonCodes, ...read.issues,
      ...(summary.dualStreamDivergent ? ['STREAM_CONFLICT'] : [])],
    scores: consistent && point ? { player1Score: point.homeScore, player2Score: point.awayScore } : null,
  };
}

/** Admin-only interpretation of stored evidence. Never used for automatic settlement. */
export function mobileReviewAdvisory(room: Room) {
  const parsed = mobileEvidence.safeParse(room.mobileStreamEvidence);
  if (!parsed.success || room.vodAnalysisJobs[0]?.status !== 'COMPLETED') return null;
  const { streams, gaps } = parsed.data;
  const readings = streams.map(binding => {
    const rows = room.streams.filter(s => s.playerId === binding.playerId && s.platform === binding.platform);
    if (rows.length !== 1 || ![room.match.player1Id, room.match.player2Id].includes(binding.playerId)) return null;
    return readArchive(rows[0]);
  }).filter(r => r !== null);
  if (!readings.length) return null;
  const reasons = new Set(readings.flatMap(r => r.reasons));
  if (readings.length !== streams.length || new Set(streams.map(s => s.playerId)).size !== streams.length)
    reasons.add('INCOMPLETE');
  const candidate = readings[0].scores;
  const agreed = candidate && readings.every(r => r.scores?.player1Score === candidate.player1Score &&
    r.scores.player2Score === candidate.player2Score);
  const scores = agreed ? candidate : null;
  if (!scores) reasons.add(readings.length > 1 ? 'STREAM_CONFLICT' : 'NO_MAPPED_FINAL');
  if (scores && reportConflict(room, scores)) reasons.add('REPORT_CONFLICT');

  // A stream can drop during setup or after the result screen. Compare absolute
  // archive timestamps, not the room's longer reporting window.
  const from = Math.min(...readings.map(r => r.from));
  const to = Math.max(...readings.map(r => r.to));
  const outside = from < to && gaps.every(gap => {
    const start = Date.parse(gap.from);
    const end = gap.to === null ? Infinity : Date.parse(gap.to);
    return start <= end && (end <= from || start >= to);
  });
  const coverage = !gaps.length ? 'CLEAR' : outside ? 'OUTSIDE_PLAY' : 'UNCERTAIN';
  if (gaps.length) reasons.add('COVERAGE_GAP');
  const recommend = scores && coverage !== 'UNCERTAIN' && [...reasons].every(reason =>
    reason === 'REPORT_CONFLICT' || (reason === 'COVERAGE_GAP' && coverage === 'OUTSIDE_PLAY'));
  return {
    player1Score: scores?.player1Score ?? null,
    player2Score: scores?.player2Score ?? null,
    confidence: Math.min(...readings.map(r => r.confidence)),
    model: [...new Set(readings.map(r => r.model))].join(', '),
    coverage,
    reasons: [...reasons],
    recommendation: recommend ? 'REVIEW_SCORE' : 'MANUAL_REVIEW',
  };
}
