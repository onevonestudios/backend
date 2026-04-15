jest.mock('@anthropic-ai/sdk', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({})),
}));

import { VodScoreAgentService } from './vod-score-agent.service';

describe('VodScoreAgentService buildConsensus', () => {
  const service = new VodScoreAgentService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  it('marks post-match consensus with 2 matching reads as reliable (dominantShare=0.5 + hasPostMatch)', () => {
    const result = (
      service as unknown as {
        buildConsensus: (
          reads: Array<{
            homeScore: number;
            awayScore: number;
            offsetSec: number;
            fullTimeBannerDetected: boolean;
            isPostMatch: boolean;
            isStoppageTime: boolean;
          }>,
          attempted: number,
        ) => {
          confidence: number;
          source: string;
          supportCount: number;
          dominantShare: number;
          reliableForSelection: boolean;
        } | null;
      }
    ).buildConsensus(
      [
        { homeScore: 5, awayScore: 7, offsetSec: 610, fullTimeBannerDetected: false, isPostMatch: true, isStoppageTime: false },
        { homeScore: 5, awayScore: 7, offsetSec: 618, fullTimeBannerDetected: false, isPostMatch: true, isStoppageTime: false },
        { homeScore: 2, awayScore: 1, offsetSec: 626, fullTimeBannerDetected: false, isPostMatch: true, isStoppageTime: false },
        { homeScore: 3, awayScore: 1, offsetSec: 634, fullTimeBannerDetected: false, isPostMatch: true, isStoppageTime: false },
      ],
      16,
    );

    expect(result).not.toBeNull();
    expect(result?.source).toBe('POST_MATCH_SCREEN');
    expect(result?.supportCount).toBe(2);
    expect(result?.dominantShare).toBe(0.5);
    // dominantShare=0.5 with hasPostMatch → reliableForSelection=true (post-match threshold is >= 0.4)
    expect(result?.reliableForSelection).toBe(true);
  });

  it('keeps strong repeated agreement reliable even without a full-time banner', () => {
    const result = (
      service as unknown as {
        buildConsensus: (
          reads: Array<{
            homeScore: number;
            awayScore: number;
            offsetSec: number;
            fullTimeBannerDetected: boolean;
            isPostMatch: boolean;
            isStoppageTime: boolean;
          }>,
          attempted: number,
        ) => {
          confidence: number;
          source: string;
          supportCount: number;
          dominantShare: number;
          reliableForSelection: boolean;
        } | null;
      }
    ).buildConsensus(
      [
        { homeScore: 2, awayScore: 1, offsetSec: 540, fullTimeBannerDetected: false, isPostMatch: false, isStoppageTime: false },
        { homeScore: 2, awayScore: 1, offsetSec: 545, fullTimeBannerDetected: false, isPostMatch: false, isStoppageTime: false },
        { homeScore: 2, awayScore: 1, offsetSec: 550, fullTimeBannerDetected: false, isPostMatch: false, isStoppageTime: false },
        { homeScore: 2, awayScore: 1, offsetSec: 555, fullTimeBannerDetected: false, isPostMatch: false, isStoppageTime: false },
        { homeScore: 1, awayScore: 1, offsetSec: 560, fullTimeBannerDetected: false, isPostMatch: false, isStoppageTime: false },
      ],
      8,
    );

    expect(result).not.toBeNull();
    expect(result?.source).toBe('HUD_CONSENSUS');
    expect(result?.supportCount).toBe(4);
    // dominantShare=0.8, count=4, no banner → reliableForSelection=true (dominantShare >= 0.5)
    expect(result?.reliableForSelection).toBe(true);
    // confidence: 0.8*0.5 + count>=2 bonus 0.1 + count>=4 bonus 0.05 = 0.55 (no banner/post)
    expect(result?.confidence).toBeGreaterThanOrEqual(0.5);
  });
});
