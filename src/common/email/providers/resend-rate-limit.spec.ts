import {
  isResendRateLimitError,
  RESEND_MIN_SEND_INTERVAL_MS,
  RESEND_RATE_LIMIT_BACKOFF_MS,
} from './resend-rate-limit';

describe('resend-rate-limit', () => {
  it('detects rate_limit_exceeded by name', () => {
    expect(
      isResendRateLimitError({
        name: 'rate_limit_exceeded',
        message: 'Too many',
      }),
    ).toBe(true);
  });

  it('detects rate limit from message', () => {
    expect(
      isResendRateLimitError({ name: 'Error', message: 'Too many requests' }),
    ).toBe(true);
    expect(
      isResendRateLimitError({ name: 'x', message: 'RATE_LIMIT hit' }),
    ).toBe(true);
  });

  it('returns false for other errors', () => {
    expect(
      isResendRateLimitError({ name: 'validation_error', message: 'bad' }),
    ).toBe(false);
  });

  it('exports pacing constants', () => {
    expect(RESEND_MIN_SEND_INTERVAL_MS).toBeGreaterThanOrEqual(220);
    expect(RESEND_RATE_LIMIT_BACKOFF_MS.length).toBe(3);
  });
});
