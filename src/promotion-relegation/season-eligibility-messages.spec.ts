import { formatEligibilityLabel, formatEligibilitySummary, buildRegistrationEligibilityMismatchMessage } from './season-eligibility-messages';

describe('season-eligibility-messages', () => {
  it('formatEligibilityLabel single division', () => {
    expect(formatEligibilityLabel('ELITE', ['PREMIER'])).toBe('Elite — Premier only');
  });

  it('formatEligibilityLabel multiple divisions', () => {
    expect(formatEligibilityLabel('BEGINNER', ['CONFERENCE', 'REGIONAL'])).toBe(
      'Beginner — Conference, Regional',
    );
  });

  it('formatEligibilitySummary', () => {
    expect(formatEligibilitySummary('INTERMEDIATE', ['ACADEMY'])).toContain('Intermediate');
    expect(formatEligibilitySummary('INTERMEDIATE', ['ACADEMY'])).toContain('Academy');
  });

  it('buildRegistrationEligibilityMismatchMessage', () => {
    expect(buildRegistrationEligibilityMismatchMessage('ADVANCED', ['CONFERENCE'], 'division')).toContain(
      'Conference',
    );
    expect(buildRegistrationEligibilityMismatchMessage('ADVANCED', ['CONFERENCE'], 'tier')).toContain(
      'different skill tier',
    );
  });
});
