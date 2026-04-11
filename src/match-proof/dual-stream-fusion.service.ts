import { Injectable } from '@nestjs/common';
import type { ScoreTimelinePoint } from './score-timeline.util';

export interface DualStreamFusionResult {
  aligned: boolean;
  divergent: boolean;
  details: string;
}

const SCORE_TOLERANCE = 0;

@Injectable()
export class DualStreamFusionService {
  /**
   * Compare two score timelines (same real timeline, different VODs).
   * Callers should pass points whose `offsetMs` is already **match-relative**
   * (e.g. after `alignTimelineToMatchKickoff` using `streamStartedAt` vs `matchStartedAt`).
   */
  fuseTimelines(
    a: ScoreTimelinePoint[],
    b: ScoreTimelinePoint[],
  ): DualStreamFusionResult {
    if (a.length === 0 || b.length === 0) {
      return {
        aligned: false,
        divergent: false,
        details: 'Insufficient timeline samples for dual-stream fusion',
      };
    }

    const byT = (p: ScoreTimelinePoint) => Math.round(p.offsetMs / 5000) * 5000;
    const mapA = new Map<number, ScoreTimelinePoint>();
    for (const p of a) {
      mapA.set(byT(p), p);
    }
    let compared = 0;
    let mismatches = 0;
    for (const pb of b) {
      const key = byT(pb);
      const pa = mapA.get(key);
      if (!pa) continue;
      compared++;
      if (
        Math.abs(pa.homeScore - pb.homeScore) > SCORE_TOLERANCE ||
        Math.abs(pa.awayScore - pb.awayScore) > SCORE_TOLERANCE
      ) {
        mismatches++;
      }
    }

    if (compared < 2) {
      return {
        aligned: false,
        divergent: false,
        details: `Only ${compared} overlapping sample(s) for dual-stream comparison`,
      };
    }

    const divergent = mismatches >= 2;
    const aligned = mismatches === 0 && compared >= 2;

    return {
      aligned,
      divergent,
      details: `Compared ${compared} points, ${mismatches} mismatch(es)`,
    };
  }
}
