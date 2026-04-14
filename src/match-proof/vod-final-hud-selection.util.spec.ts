import {
  selectEffectiveFinalHud,
  vodHudPairsEqual,
} from './vod-final-hud-selection.util';

describe('vodHudPairsEqual', () => {
  it('returns false when either side is null', () => {
    expect(vodHudPairsEqual(null, { homeScore: 1, awayScore: 2 })).toBe(false);
    expect(vodHudPairsEqual({ homeScore: 1, awayScore: 2 }, null)).toBe(false);
  });

  it('returns true for equal pairs', () => {
    expect(
      vodHudPairsEqual(
        { homeScore: 2, awayScore: 1 },
        { homeScore: 2, awayScore: 1 },
      ),
    ).toBe(true);
  });

  it('returns false when scores differ', () => {
    expect(
      vodHudPairsEqual(
        { homeScore: 2, awayScore: 1 },
        { homeScore: 1, awayScore: 2 },
      ),
    ).toBe(false);
  });
});

describe('selectEffectiveFinalHud', () => {
  const base = {
    agentConfidenceOverride: 0.78,
    agentReliableForOverride: true,
    timelineLowSampleThreshold: 4,
  };

  it('returns NONE when both sources missing', () => {
    const r = selectEffectiveFinalHud({
      ...base,
      finalT: null,
      finalHudFromAgent: null,
      agentConfidence: null,
      timelineSampleCount: 0,
      monotonicityOk: true,
    });
    expect(r.effectiveFinalHud).toBeNull();
    expect(r.reason).toBe('NONE');
    expect(r.timelineDisagreedWithAgent).toBe(false);
  });

  it('uses timeline only', () => {
    const r = selectEffectiveFinalHud({
      ...base,
      finalT: { homeScore: 3, awayScore: 1 },
      finalHudFromAgent: null,
      agentConfidence: 0.9,
      timelineSampleCount: 12,
      monotonicityOk: true,
    });
    expect(r.effectiveFinalHud).toEqual({ homeScore: 3, awayScore: 1 });
    expect(r.reason).toBe('TIMELINE_ONLY');
  });

  it('uses agent only', () => {
    const r = selectEffectiveFinalHud({
      ...base,
      finalT: null,
      finalHudFromAgent: { homeScore: 2, awayScore: 2 },
      agentConfidence: 0.7,
      timelineSampleCount: 0,
      monotonicityOk: false,
    });
    expect(r.effectiveFinalHud).toEqual({ homeScore: 2, awayScore: 2 });
    expect(r.reason).toBe('AGENT_ONLY');
  });

  it('uses timeline when both agree', () => {
    const pair = { homeScore: 1, awayScore: 0 };
    const r = selectEffectiveFinalHud({
      ...base,
      finalT: pair,
      finalHudFromAgent: pair,
      agentConfidence: 0.5,
      timelineSampleCount: 20,
      monotonicityOk: true,
    });
    expect(r.effectiveFinalHud).toEqual(pair);
    expect(r.reason).toBe('BOTH_AGREE_USE_TIMELINE');
    expect(r.timelineDisagreedWithAgent).toBe(false);
  });

  it('on disagreement prefers agent when confidence >= override', () => {
    const r = selectEffectiveFinalHud({
      ...base,
      finalT: { homeScore: 0, awayScore: 1 },
      finalHudFromAgent: { homeScore: 1, awayScore: 0 },
      agentConfidence: 0.85,
      timelineSampleCount: 30,
      monotonicityOk: true,
    });
    expect(r.effectiveFinalHud).toEqual({ homeScore: 1, awayScore: 0 });
    expect(r.reason).toBe('DISAGREE_PREFER_AGENT_HIGH_CONFIDENCE');
    expect(r.agentOverrodeTimeline).toBe(true);
    expect(r.timelineDisagreedWithAgent).toBe(true);
  });

  it('on disagreement prefers agent when timeline not monotonic', () => {
    const r = selectEffectiveFinalHud({
      ...base,
      finalT: { homeScore: 0, awayScore: 1 },
      finalHudFromAgent: { homeScore: 1, awayScore: 0 },
      agentConfidence: 0.72,
      timelineSampleCount: 30,
      monotonicityOk: false,
    });
    expect(r.effectiveFinalHud).toEqual({ homeScore: 1, awayScore: 0 });
    expect(r.reason).toBe('DISAGREE_PREFER_AGENT_TIMELINE_NOT_MONOTONIC');
    expect(r.agentOverrodeTimeline).toBe(true);
  });

  it('on disagreement prefers agent when timeline sparse', () => {
    const r = selectEffectiveFinalHud({
      ...base,
      finalT: { homeScore: 0, awayScore: 1 },
      finalHudFromAgent: { homeScore: 1, awayScore: 0 },
      agentConfidence: 0.72,
      timelineSampleCount: 2,
      monotonicityOk: true,
    });
    expect(r.effectiveFinalHud).toEqual({ homeScore: 1, awayScore: 0 });
    expect(r.reason).toBe('DISAGREE_PREFER_AGENT_TIMELINE_SPARSE');
    expect(r.agentOverrodeTimeline).toBe(true);
  });

  it('uses the caller-provided sanitized sample count when deciding sparsity', () => {
    const r = selectEffectiveFinalHud({
      ...base,
      finalT: { homeScore: 3, awayScore: 2 },
      finalHudFromAgent: { homeScore: 2, awayScore: 2 },
      agentConfidence: 0.72,
      timelineSampleCount: 1,
      monotonicityOk: true,
    });
    expect(r.effectiveFinalHud).toEqual({ homeScore: 2, awayScore: 2 });
    expect(r.reason).toBe('DISAGREE_PREFER_AGENT_TIMELINE_SPARSE');
  });

  it('returns unresolved when timeline is noisy and agent is weak', () => {
    const r = selectEffectiveFinalHud({
      ...base,
      finalT: { homeScore: 5, awayScore: 3 },
      finalHudFromAgent: { homeScore: 5, awayScore: 7 },
      agentConfidence: 0.61,
      timelineSampleCount: 9,
      monotonicityOk: false,
    });
    expect(r.effectiveFinalHud).toBeNull();
    expect(r.reason).toBe('DISAGREE_UNRESOLVED_AGENT_WEAK');
    expect(r.agentOverrodeTimeline).toBe(false);
  });

  it('returns unresolved when agent is not reliable enough to break a sparse disagreement', () => {
    const r = selectEffectiveFinalHud({
      ...base,
      agentReliableForOverride: false,
      finalT: { homeScore: 3, awayScore: 2 },
      finalHudFromAgent: { homeScore: 2, awayScore: 2 },
      agentConfidence: 0.85,
      timelineSampleCount: 1,
      monotonicityOk: true,
    });
    expect(r.effectiveFinalHud).toBeNull();
    expect(r.reason).toBe('DISAGREE_UNRESOLVED_AGENT_WEAK');
  });

  it('on disagreement prefers monotonic timeline when agent not trusted', () => {
    const r = selectEffectiveFinalHud({
      ...base,
      finalT: { homeScore: 0, awayScore: 1 },
      finalHudFromAgent: { homeScore: 1, awayScore: 0 },
      agentConfidence: 0.5,
      timelineSampleCount: 20,
      monotonicityOk: true,
    });
    expect(r.effectiveFinalHud).toEqual({ homeScore: 0, awayScore: 1 });
    expect(r.reason).toBe('DISAGREE_PREFER_TIMELINE_MONOTONIC');
    expect(r.agentOverrodeTimeline).toBe(false);
  });
});
