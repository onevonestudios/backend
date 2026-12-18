import { TemplateService } from './template.service';

describe('oneVone transactional emails', () => {
  const templates = new TemplateService();
  const frontendUrl = 'https://example.test';
  const leagueUrl = `${frontendUrl}/league/1?tab=matches&matchId=123`;

  it.each([
    'verification-email',
    'withdrawal-confirmation-email',
    'marketplace-buy-otp',
    'marketplace-listing-otp',
  ])('renders one copyable code and an expiry for %s', (name) => {
    const html = templates.renderTemplate(name, {
      otp: '012345',
      cardLabel: 'Stars & Stripes',
      priceDollars: '500 coins',
    });
    expect(html.match(/012345/g)).toHaveLength(1);
    expect(html).toContain('Expires in 15 minutes');
    expect(html).not.toContain('href=""');
    expect(html).not.toContain('$500');
    const text = templates.stripHtml(html);
    expect(text).toContain('012345');
    expect(text).not.toMatch(/@media|font-family|<table|<!doctype/);
    if (name.startsWith('marketplace')) {
      expect(text).toContain('Stars & Stripes for 500 coins');
    }
  });

  it.each([
    ['password-reset', 'resetUrl', '1 hour'],
    ['admin-invitation', 'inviteUrl', '24 hours'],
  ])('retains the %s link and expiration in both formats', (name, key, ttl) => {
    const url = `${frontendUrl}/account?token=sample&from=mail`;
    const html = templates.renderTemplate(name, {
      [key]: url,
      firstName: 'Alex',
      frontendUrl,
    });
    expect(html).toContain(
      'href="https://example.test/account?token&#x3D;sample&amp;from&#x3D;mail"',
    );
    expect(html).toContain('background-color:#00d1a7;color:#1f2937');
    expect(html).toContain('<v:roundrect');
    const text = templates.stripHtml(html);
    expect(text).toContain(url);
    expect(text).not.toContain(`${url}: ${url}`);
    expect(text).toContain(ttl);
  });

  it.each([
    [undefined, false, '24 hours', 'View league'],
    [undefined, true, '1 hour', 'View league'],
    [15, false, '15 minutes', 'Open match room'],
    [5, false, '5 minutes', 'Open match room'],
  ] as const)(
    'keeps the correct match action (%s, %s)',
    (minutesBefore, isOneHour, time, label) => {
      const html = templates.renderTemplate('match-reminder', {
        minutesBefore,
        isOneHour,
        isMatchRoomLink: Boolean(minutesBefore),
        leagueUrl,
        leagueName: 'Premier',
        opponentName: 'A & B',
        scheduledAt: '16:00 WAT',
      });
      const text = templates.stripHtml(html);
      expect(text).toContain(`A & B starts in ${time}`);
      expect(text).toContain('16:00 WAT');
      expect(text).toContain(`${label}: ${leagueUrl}`);
    },
  );

  it.each([
    [
      'match-schedule-updated',
      { oldDate: 'Monday', newDate: 'Tuesday' },
      'New kick-off time',
    ],
    [
      'match-reschedule-request',
      { currentDate: 'Monday', proposedDate: 'Tuesday' },
      'Proposed time',
    ],
    [
      'match-reschedule-request',
      { isReminder: true, currentDate: 'Monday', proposedDate: 'Tuesday' },
      'Reminder',
    ],
  ] as const)(
    'distinguishes existing and new times in %s',
    (name, dates, label) => {
      const text = templates.stripHtml(
        templates.renderTemplate(name, {
          ...dates,
          leagueUrl,
          leagueName: 'Premier',
          opponentName: 'Ace',
          requesterName: 'Ace',
        }),
      );
      expect(text).toContain(label);
      expect(text).toContain('Monday');
      expect(text).toContain('Tuesday');
      expect(text).toContain(leagueUrl);
    },
  );

  it('escapes the forfeit message without confusing it with layout HTML', () => {
    const html = templates.renderTemplate('match-forfeit', {
      title: 'Match forfeited',
      body: '<b>Player</b> did not arrive.',
      leagueName: 'Premier',
      score: '3–0',
      leagueUrl,
    });
    expect(html).toContain('&lt;b&gt;Player&lt;/b&gt;');
    expect(html).not.toContain('<b>Player</b>');
    expect(html).toContain('3–0');
    expect(html).toContain('cannot be disputed');
  });

  it.each([
    [
      'match-confirmation',
      { score: '2–0', opponentName: 'Ace' },
      '2–0',
      '/matches',
    ],
    [
      'skill-verification',
      { status: 'approved', notes: 'Great game' },
      'Great game',
      '/profile',
    ],
    [
      'skill-verification',
      { status: 'rejected' },
      'wasn’t approved',
      '/profile',
    ],
    [
      'promotion-relegation',
      { type: 'promotion', nextSeasonPlacement: 'Elite' },
      'Elite',
      '/dashboard',
    ],
    [
      'promotion-relegation',
      { type: 'relegation' },
      'Your next season',
      '/dashboard',
    ],
    [
      'pilot-application-confirmation',
      {
        fullName: 'Alex',
        gamertag: 'Ace',
        platformLabel: 'iOS',
        skillLevelLabel: 'Pro',
        country: 'Nigeria',
      },
      'Ace',
      '',
    ],
  ] as const)(
    'renders %s with the shared layout and correct destination',
    (name, fields, expected, path) => {
      const html = templates.renderTemplate(name, {
        ...fields,
        frontendUrl,
        currentPlacementLabel: 'Division 2',
      });
      expect(html.match(/<h1\b/g)).toHaveLength(1);
      expect(html).toContain('max-width:540px');
      expect(html).toContain('Lexend');
      expect(html).toContain(expected);
      expect(html).toContain(`href="${frontendUrl}${path}"`);
      expect(html).not.toMatch(/Inconsolata|undefined|{{|href=""/);
      if (!('notes' in fields)) expect(html).not.toContain('Reviewer’s note');
      if (!('nextSeasonPlacement' in fields))
        expect(html).not.toContain('>Next season<');
      expect(html).not.toContain('What excites you');
    },
  );
});
