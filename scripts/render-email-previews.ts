// Run `bun scripts/render-email-previews.ts` to refresh the checked-in examples.
// Only render local sample data. No email provider or application config is loaded.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TemplateService } from '../src/common/email/services/template.service';

const frontendUrl = 'https://example.test';
const match = {
  leagueName: 'Weekend League',
  opponentName: 'Ace10',
  leagueUrl: `${frontendUrl}/league/demo?tab=matches`,
};
const samples = {
  'verification-email': { title: 'Verify your email', otp: '123456' },
  'password-reset': {
    title: 'Reset your password',
    resetUrl: `${frontendUrl}/reset-password?token=sample`,
  },
  'admin-invitation': {
    title: 'Admin invitation',
    firstName: 'Alex',
    inviteUrl: `${frontendUrl}/auth/invite?token=sample`,
  },
  'skill-verification': { title: 'Skill verification', status: 'approved' },
  'promotion-relegation': {
    title: 'League update',
    type: 'promotion',
    currentPlacementLabel: 'Division 2',
    nextSeasonPlacement: 'Division 1',
  },
  'match-confirmation': { ...match, title: 'Confirm your score', score: '3–2' },
  'match-reminder': {
    ...match,
    title: 'Match reminder',
    scheduledAt: 'Saturday, 18:00 WAT',
    isOneHour: true,
  },
  'match-schedule-updated': {
    ...match,
    title: 'Match time updated',
    oldDate: 'Saturday, 18:00 WAT',
    newDate: 'Sunday, 16:00 WAT',
  },
};

const templates = new TemplateService();
const directory = join(__dirname, '../src/common/email/templates/html');
for (const [name, sample] of Object.entries(samples)) {
  const html = templates
    .renderTemplate(name, { frontendUrl, ...sample })
    .replace(/[ \t]+$/gm, '');
  writeFileSync(join(directory, `${name}.html`), `${html}\n`);
}
