/** Stay under Resend's 5 req/s with margin for jitter. */
export const RESEND_MIN_SEND_INTERVAL_MS = 230;

export const RESEND_RATE_LIMIT_BACKOFF_MS = [1000, 2000, 4000] as const;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isResendRateLimitError(error: {
  name?: string;
  message?: string;
}): boolean {
  const name = error.name ?? '';
  const message = error.message ?? '';
  return (
    name === 'rate_limit_exceeded' ||
    message.toLowerCase().includes('rate_limit') ||
    message.toLowerCase().includes('too many requests')
  );
}
