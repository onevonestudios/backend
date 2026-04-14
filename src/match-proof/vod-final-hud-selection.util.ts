/** Broadcast HUD pair (left/home vs right/away as produced by OCR pipeline). */
export type VodHudPair = { homeScore: number; awayScore: number };

export function vodHudPairsEqual(
  a: VodHudPair | null | undefined,
  b: VodHudPair | null | undefined,
): boolean {
  if (!a || !b) return false;
  return a.homeScore === b.homeScore && a.awayScore === b.awayScore;
}

export type FinalHudSelectionReason =
  | 'TIMELINE_ONLY'
  | 'AGENT_ONLY'
  | 'BOTH_AGREE_USE_TIMELINE'
  | 'DISAGREE_PREFER_AGENT_HIGH_CONFIDENCE'
  | 'DISAGREE_PREFER_AGENT_TIMELINE_NOT_MONOTONIC'
  | 'DISAGREE_PREFER_AGENT_TIMELINE_SPARSE'
  | 'DISAGREE_UNRESOLVED_AGENT_WEAK'
  | 'DISAGREE_PREFER_TIMELINE_MONOTONIC'
  | 'NONE';

export interface SelectEffectiveFinalHudInput {
  finalT: VodHudPair | null;
  finalHudFromAgent: VodHudPair | null;
  /** Raw agent confidence (0–1); may exceed gate used for `finalHudFromAgent`. */
  agentConfidence: number | null | undefined;
  agentReliableForOverride: boolean;
  timelineSampleCount: number;
  monotonicityOk: boolean;
  /** Prefer agent on disagreement when agent confidence >= this. */
  agentConfidenceOverride: number;
  /** Prefer agent on disagreement when timeline has fewer than this many samples (and agent HUD exists). */
  timelineLowSampleThreshold: number;
}

export interface SelectEffectiveFinalHudResult {
  effectiveFinalHud: VodHudPair | null;
  reason: FinalHudSelectionReason;
  /** True when both sources produced a HUD pair but with different scores. */
  timelineDisagreedWithAgent: boolean;
  /** True when timeline had a final pair but the selected HUD came from the agent. */
  agentOverrodeTimeline: boolean;
}

/**
 * Choose final broadcast (home/away) HUD scores from timeline vs score agent.
 * Pure function for unit testing and {@link VodAnalysisProcessor}.
 */
export function selectEffectiveFinalHud(
  input: SelectEffectiveFinalHudInput,
): SelectEffectiveFinalHudResult {
  const {
    finalT,
    finalHudFromAgent,
    agentConfidence,
    agentReliableForOverride,
    timelineSampleCount,
    monotonicityOk,
    agentConfidenceOverride,
    timelineLowSampleThreshold,
  } = input;

  const ac =
    typeof agentConfidence === 'number' &&
    Number.isFinite(agentConfidence) &&
    agentConfidence >= 0
      ? agentConfidence
      : 0;

  const disagree =
    Boolean(finalT) &&
    Boolean(finalHudFromAgent) &&
    !vodHudPairsEqual(finalT, finalHudFromAgent);
  const agentDisagreementFloor = Math.max(
    0.68,
    agentConfidenceOverride - 0.1,
  );

  if (!finalT && !finalHudFromAgent) {
    return {
      effectiveFinalHud: null,
      reason: 'NONE',
      timelineDisagreedWithAgent: false,
      agentOverrodeTimeline: false,
    };
  }

  if (finalT && !finalHudFromAgent) {
    return {
      effectiveFinalHud: finalT,
      reason: 'TIMELINE_ONLY',
      timelineDisagreedWithAgent: false,
      agentOverrodeTimeline: false,
    };
  }

  if (!finalT && finalHudFromAgent) {
    return {
      effectiveFinalHud: finalHudFromAgent,
      reason: 'AGENT_ONLY',
      timelineDisagreedWithAgent: false,
      agentOverrodeTimeline: false,
    };
  }

  // Both non-null from here
  const t = finalT!;
  const a = finalHudFromAgent!;

  if (!disagree) {
    return {
      effectiveFinalHud: t,
      reason: 'BOTH_AGREE_USE_TIMELINE',
      timelineDisagreedWithAgent: false,
      agentOverrodeTimeline: false,
    };
  }

  if (ac >= agentConfidenceOverride && agentReliableForOverride) {
    return {
      effectiveFinalHud: a,
      reason: 'DISAGREE_PREFER_AGENT_HIGH_CONFIDENCE',
      timelineDisagreedWithAgent: true,
      agentOverrodeTimeline: true,
    };
  }

  if (!monotonicityOk) {
    if (!agentReliableForOverride || ac < agentDisagreementFloor) {
      return {
        effectiveFinalHud: null,
        reason: 'DISAGREE_UNRESOLVED_AGENT_WEAK',
        timelineDisagreedWithAgent: true,
        agentOverrodeTimeline: false,
      };
    }
    return {
      effectiveFinalHud: a,
      reason: 'DISAGREE_PREFER_AGENT_TIMELINE_NOT_MONOTONIC',
      timelineDisagreedWithAgent: true,
      agentOverrodeTimeline: true,
    };
  }

  if (
    timelineSampleCount < timelineLowSampleThreshold &&
    finalHudFromAgent
  ) {
    if (!agentReliableForOverride || ac < agentDisagreementFloor) {
      return {
        effectiveFinalHud: null,
        reason: 'DISAGREE_UNRESOLVED_AGENT_WEAK',
        timelineDisagreedWithAgent: true,
        agentOverrodeTimeline: false,
      };
    }
    return {
      effectiveFinalHud: a,
      reason: 'DISAGREE_PREFER_AGENT_TIMELINE_SPARSE',
      timelineDisagreedWithAgent: true,
      agentOverrodeTimeline: true,
    };
  }

  return {
    effectiveFinalHud: t,
    reason: 'DISAGREE_PREFER_TIMELINE_MONOTONIC',
    timelineDisagreedWithAgent: true,
    agentOverrodeTimeline: false,
  };
}
