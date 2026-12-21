import {
  parseTwitchHelixDuration,
  parseYoutubeIso8601Duration,
  computeEffectiveStreamEndUtcMs,
  performMatchWindowTemporalValidation,
  streamMetadataOverlapsMatchWindow,
} from './stream-validation-temporal.util';
import { mobileSampleWindow, validateMobileWindow } from './mobile-vod-timing';

describe('parseTwitchHelixDuration', () => {
  it('parses h/m/s segments', () => {
    expect(parseTwitchHelixDuration('3h44m21s')).toBe(3 * 3600 + 44 * 60 + 21);
    expect(parseTwitchHelixDuration('45m')).toBe(45 * 60);
    expect(parseTwitchHelixDuration('32s')).toBe(32);
  });

  it('returns null for empty', () => {
    expect(parseTwitchHelixDuration('')).toBeNull();
    expect(parseTwitchHelixDuration(undefined)).toBeNull();
  });
});

describe('parseYoutubeIso8601Duration', () => {
  it('parses PT form', () => {
    expect(parseYoutubeIso8601Duration('PT1H2M10S')).toBe(3600 + 120 + 10);
    expect(parseYoutubeIso8601Duration('PT15M')).toBe(900);
    expect(parseYoutubeIso8601Duration('PT45S')).toBe(45);
  });
});

describe('computeEffectiveStreamEndUtcMs', () => {
  const start = new Date('2026-04-16T12:00:00.000Z');

  it('uses endedAt when set', () => {
    const end = new Date('2026-04-16T13:00:00.000Z');
    expect(
      computeEffectiveStreamEndUtcMs({
        startedAt: start,
        endedAt: end,
        durationSec: 999,
      }),
    ).toBe(end.getTime());
  });

  it('uses duration when endedAt missing', () => {
    expect(
      computeEffectiveStreamEndUtcMs({
        startedAt: start,
        endedAt: null,
        durationSec: 3600,
      }),
    ).toBe(start.getTime() + 3600_000);
  });
});

describe('performMatchWindowTemporalValidation', () => {
  const matchStart = new Date('2026-04-16T12:00:00.000Z');
  const matchEnd = new Date('2026-04-16T12:30:00.000Z');

  it.each([true, false])('allows exactly 15 minutes of delay but no more (live=%s)', (isLive) => {
    const end = new Date('2026-04-16T13:30:00.000Z');
    const validate = (startedAt: Date) =>
      performMatchWindowTemporalValidation(
        { isLive, startedAt, endedAt: isLive ? null : end },
        matchStart,
        end,
      );
    expect(validate(new Date('2026-04-16T12:15:00.000Z'))).toBeUndefined();
    expect(validate(new Date('2026-04-16T12:15:00.001Z'))).toContain('within 15 minutes');
  });

  it('still requires 80% archive coverage within the start grace period', () => {
    expect(
      performMatchWindowTemporalValidation(
        { startedAt: new Date('2026-04-16T12:10:00.000Z'), endedAt: matchEnd },
        matchStart,
        matchEnd,
      ),
    ).toContain('less than 80%');
  });

  it('accepts exactly half of a mobile match but not the same console archive', () => {
    const mobileEnd = new Date('2026-04-16T12:08:00.000Z');
    const startedAt = new Date('2026-04-16T12:04:00.000Z');
    expect(
      performMatchWindowTemporalValidation(
        { startedAt, endedAt: mobileEnd },
        matchStart,
        mobileEnd,
      ),
    ).toContain('less than 80%');
    expect(
      validateMobileWindow(
        { startedAt, endedAt: mobileEnd },
        matchStart,
        mobileEnd,
      ),
    ).toBeUndefined();
  });

  it('still rejects a mobile archive that covers less than half the match', () => {
    const mobileEnd = new Date('2026-04-16T12:08:00.000Z');
    expect(
      validateMobileWindow(
        {
          startedAt: new Date('2026-04-16T12:05:00.000Z'),
          endedAt: mobileEnd,
        },
        matchStart,
        mobileEnd,
      ),
    ).toContain('less than 50%');
  });

  it('uses the recorded window for delayed mobile reporting without relaxing console timing', () => {
    const end = new Date(+matchStart + 480000);
    const vod = { startedAt: matchStart, endedAt: null, durationSec: 300 };
    expect(validateMobileWindow(vod, matchStart, end)).toBeUndefined();
    expect(performMatchWindowTemporalValidation(vod, matchStart, end)).toContain('ended too early');
    expect(validateMobileWindow({ ...vod, durationSec: 0 }, matchStart, end)).toBeDefined();
    expect(validateMobileWindow({ ...vod, startedAt: end }, matchStart, end)).toBeDefined();
    expect(validateMobileWindow(vod, end, matchStart)).toBeDefined();
    expect(validateMobileWindow({ ...vod, startedAt: new Date(+matchStart + 960000) }, matchStart, matchEnd))
      .toContain('15 minutes');
  });

  it('covers delayed opening play without dropping the final result or exceeding 16 samples', () => {
    const end = new Date(+matchStart + 467000);
    const { offsets } = mobileSampleWindow(matchStart, end, matchStart, end, null);
    expect(offsets).toEqual(expect.arrayContaining([30, 40, 50, 60, 420, 452, 461]));
    expect(offsets.length).toBeLessThanOrEqual(16);
  });

  it('samples the actual archive when it starts late or ends before reporting', () => {
    const end = new Date(+matchStart + 480000);
    const late = new Date(+matchStart + 180000);
    const window = mobileSampleWindow(matchStart, end, late, end, null);
    expect(window.duration).toBe(300);
    expect(window.offsets.at(-1)).toBe(299);
    expect(mobileSampleWindow(matchStart, end, matchStart, end, 60).duration).toBe(420);
    expect(() => mobileSampleWindow(matchStart, end, matchStart, end, 500)).toThrow('MISSING_FOOTAGE');
  });

  it('rejects offline VOD starting long before match without overlap', () => {
    const err = performMatchWindowTemporalValidation(
      {
        isLive: false,
        startedAt: new Date('2026-04-10T12:00:00.000Z'),
        endedAt: null,
        durationSec: 3600,
      },
      matchStart,
      matchEnd,
    );
    expect(err).toBeDefined();
  });

  it('accepts live stream that starts on time', () => {
    expect(
      performMatchWindowTemporalValidation(
        {
          isLive: true,
          startedAt: new Date('2026-04-16T12:02:00.000Z'),
          endedAt: null,
        },
        matchStart,
        matchEnd,
      ),
    ).toBeUndefined();
  });

  it('requires duration or end for offline overlap fraction', () => {
    const err = performMatchWindowTemporalValidation(
      {
        isLive: false,
        startedAt: matchStart,
        endedAt: null,
        durationSec: null,
      },
      matchStart,
      matchEnd,
    );
    expect(err).toBe(
      'Cannot verify stream covers this match (no end time or duration)',
    );
  });
});

describe('streamMetadataOverlapsMatchWindow', () => {
  const ms = new Date('2026-04-16T12:00:00.000Z');
  const me = new Date('2026-04-16T12:30:00.000Z');

  it('returns true when intervals overlap buffered window', () => {
    expect(
      streamMetadataOverlapsMatchWindow(
        {
          isLive: false,
          startedAt: new Date('2026-04-16T11:50:00.000Z'),
          endedAt: new Date('2026-04-16T12:40:00.000Z'),
        },
        ms,
        me,
      ),
    ).toBe(true);
  });

  it('returns false when archive ends before match window', () => {
    expect(
      streamMetadataOverlapsMatchWindow(
        {
          isLive: false,
          startedAt: new Date('2026-04-16T10:00:00.000Z'),
          endedAt: new Date('2026-04-16T11:00:00.000Z'),
        },
        ms,
        me,
      ),
    ).toBe(false);
  });

  it('returns true when archive started long before kickoff but still runs past match start', () => {
    expect(
      streamMetadataOverlapsMatchWindow(
        {
          isLive: false,
          startedAt: new Date('2026-04-16T09:30:00.000Z'),
          endedAt: new Date('2026-04-16T12:20:00.000Z'),
        },
        ms,
        me,
      ),
    ).toBe(true);
  });
});
