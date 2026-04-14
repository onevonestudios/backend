import {
  finalScoresFromTimeline,
  sanitizeTimeline,
  selectReliableFinalScoresFromTimeline,
  type ScoreTimelinePoint,
} from './score-timeline.util';

describe('sanitizeTimeline', () => {
  it('drops bogus kickoff scores from the opening minute', () => {
    const timeline: ScoreTimelinePoint[] = [
      { offsetMs: 0, homeScore: 5, awayScore: 7 },
      { offsetMs: 30_000, homeScore: 0, awayScore: 0 },
      { offsetMs: 60_000, homeScore: 1, awayScore: 0 },
    ];

    const result = sanitizeTimeline(timeline);

    expect(result.points).toEqual([
      { offsetMs: 30_000, homeScore: 0, awayScore: 0 },
      { offsetMs: 60_000, homeScore: 1, awayScore: 0 },
    ]);
    expect(result.droppedCount).toBe(1);
  });

  it('drops an isolated mid-match spike before final score derivation', () => {
    const timeline: ScoreTimelinePoint[] = [
      { offsetMs: 0, homeScore: 0, awayScore: 0 },
      { offsetMs: 300_000, homeScore: 1, awayScore: 0 },
      { offsetMs: 330_000, homeScore: 5, awayScore: 7 },
      { offsetMs: 360_000, homeScore: 1, awayScore: 0 },
      { offsetMs: 390_000, homeScore: 2, awayScore: 1 },
    ];

    const result = sanitizeTimeline(timeline);

    expect(result.points).toEqual([
      { offsetMs: 0, homeScore: 0, awayScore: 0 },
      { offsetMs: 300_000, homeScore: 1, awayScore: 0 },
      { offsetMs: 360_000, homeScore: 1, awayScore: 0 },
      { offsetMs: 390_000, homeScore: 2, awayScore: 1 },
    ]);
    expect(finalScoresFromTimeline(result.points)).toEqual({
      homeScore: 2,
      awayScore: 1,
    });
  });

  it('drops a last-sample jump that is too large for the elapsed time', () => {
    const timeline: ScoreTimelinePoint[] = [
      { offsetMs: 0, homeScore: 0, awayScore: 0 },
      { offsetMs: 600_000, homeScore: 2, awayScore: 1 },
      { offsetMs: 630_000, homeScore: 6, awayScore: 7 },
    ];

    const result = sanitizeTimeline(timeline);

    expect(result.points).toEqual([
      { offsetMs: 0, homeScore: 0, awayScore: 0 },
      { offsetMs: 600_000, homeScore: 2, awayScore: 1 },
    ]);
    expect(finalScoresFromTimeline(result.points)).toEqual({
      homeScore: 2,
      awayScore: 1,
    });
  });

  it('returns null when the sanitized timeline still has no stable final consensus', () => {
    const timeline: ScoreTimelinePoint[] = [
      { offsetMs: 135_000, homeScore: 2, awayScore: 1 },
      { offsetMs: 385_000, homeScore: 3, awayScore: 1 },
      { offsetMs: 450_000, homeScore: 1, awayScore: 4 },
      { offsetMs: 585_000, homeScore: 5, awayScore: 3 },
      { offsetMs: 675_000, homeScore: 0, awayScore: 0 },
      { offsetMs: 810_000, homeScore: 0, awayScore: 3 },
    ];

    const result = selectReliableFinalScoresFromTimeline(timeline);

    expect(result.finalScores).toBeNull();
    expect(result.reliableForSelection).toBe(false);
    expect(result.reason).toBe('UNRELIABLE');
  });

  it('uses stable suffix consensus when late samples repeat the same final score', () => {
    const timeline: ScoreTimelinePoint[] = [
      { offsetMs: 120_000, homeScore: 1, awayScore: 0 },
      { offsetMs: 300_000, homeScore: 2, awayScore: 1 },
      { offsetMs: 540_000, homeScore: 3, awayScore: 2 },
      { offsetMs: 585_000, homeScore: 3, awayScore: 2 },
      { offsetMs: 630_000, homeScore: 0, awayScore: 0 },
      { offsetMs: 675_000, homeScore: 3, awayScore: 2 },
    ];

    const result = selectReliableFinalScoresFromTimeline(timeline);

    expect(result.finalScores).toEqual({
      homeScore: 3,
      awayScore: 2,
    });
    expect(result.reliableForSelection).toBe(true);
    expect(result.reason).toBe('STABLE_SUFFIX_CONSENSUS');
  });
});
