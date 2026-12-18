import {
  fcMobileDisplayNameSeed,
  formatLocalNgPhone,
  normalizeNigerianMsisdn,
} from './phone.util';

describe('normalizeNigerianMsisdn', () => {
  it('accepts local 0-prefixed numbers', () => {
    expect(normalizeNigerianMsisdn('0803 123 4567')).toBe('2348031234567');
  });

  it('accepts +234 numbers', () => {
    expect(normalizeNigerianMsisdn('+2348031234567')).toBe('2348031234567');
  });

  it('rejects too-short or landline-shaped numbers', () => {
    expect(normalizeNigerianMsisdn('0803123')).toBeNull();
    expect(normalizeNigerianMsisdn('2341234567890')).toBeNull();
    expect(normalizeNigerianMsisdn('not-a-phone')).toBeNull();
  });
});

describe('formatLocalNgPhone', () => {
  it('converts stored MSISDN to local 0-prefix', () => {
    expect(formatLocalNgPhone('2348031234567')).toBe('08031234567');
  });
});

describe('fcMobileDisplayNameSeed', () => {
  it('uses the email local part', () => {
    expect(fcMobileDisplayNameSeed('Ace@Example.com')).toBe('Ace');
  });

  it('drops plus-address characters from the local part', () => {
    expect(fcMobileDisplayNameSeed('profchydon+21@gmail.com')).toBe(
      'profchydon21',
    );
  });
});
