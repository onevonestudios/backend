/** Nigerian mobile numbers stored as 234 + 10 digits (e.g. 2348031234567). */
const NG_MSISDN = /^234[789]\d{9}$/;

export function normalizeNigerianMsisdn(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  let msisdn = digits;
  if (digits.startsWith('0') && digits.length === 11) {
    msisdn = `234${digits.slice(1)}`;
  } else if (digits.startsWith('234') && digits.length === 13) {
    msisdn = digits;
  } else {
    return null;
  }
  return NG_MSISDN.test(msisdn) ? msisdn : null;
}

/**
 * Unique-enough Profile.displayName until the player sets their FC Mobile
 * name on the post-login onboarding list.
 */
export function fcMobileDisplayNameSeed(email: string): string {
  const local = (email.split('@')[0] ?? 'Player').replace(/[^A-Za-z0-9._-]/g, '');
  const base = local || 'Player';
  return base.slice(0, 50);
}

/** Display 2348031234567 as 08031234567 for the player. */
export function formatLocalNgPhone(msisdn: string): string {
  const digits = msisdn.replace(/\D/g, '');
  if (digits.startsWith('234') && digits.length === 13) {
    return `0${digits.slice(3)}`;
  }
  return msisdn;
}

