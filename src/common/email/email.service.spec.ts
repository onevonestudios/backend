import { ConfigService } from '../../config/config.service';
import { EmailService } from './email.service';
import { ResendEmailProvider } from './providers/resend-email.provider';
import { TemplateService } from './services/template.service';

jest.mock('./providers/resend-email.provider');

describe('Unread notification emails', () => {
  const frontendUrl = 'https://example.test';
  const to = 'player@example.test';
  const message = {
    minutesUnread: 1,
    messagePreview: 'Ready? <b>Now</b> & later',
  };
  const mail = new EmailService(
    {
      email: { enabled: true, provider: 'resend' },
      app: { frontendUrl },
    } as unknown as ConfigService,
    new TemplateService(),
  );

  it('keeps staff, player and fixture destinations distinct and escapes chat text', async () => {
    const leagueFixtureUrl = `${frontendUrl}/league/1?tab=matches&matchId=42`;
    await mail.sendSupportUnreadStaffNotification(to, {
      ...message,
      userName: 'A & B',
    });
    await mail.sendSupportUnreadUserNotification(to, message);
    await mail.sendMatchChatUnreadNotification(to, {
      ...message,
      leagueFixtureUrl,
      senderName: 'Rival',
      opponentName: 'Ace',
      leagueName: 'Premier',
    });

    const provider = jest.mocked(ResendEmailProvider.prototype);
    const calls = provider.sendEmail.mock.calls;
    expect(calls).toHaveLength(3);
    const destinations = [
      '/admin/support',
      '/support',
      '/league/1?tab=matches&matchId=42',
    ];
    calls.forEach(([email], index) => {
      expect(email.to).toBe(to);
      expect(email.html).toContain('Ready? &lt;b&gt;Now&lt;/b&gt; &amp; later');
      expect(email.html).not.toContain('<b>Now</b>');
      expect(email.text).toContain('1 minute ago');
      expect(email.text).toContain(message.messagePreview);
      expect(email.text).toContain(frontendUrl + destinations[index]);
    });
    expect(calls[1][0].text).not.toContain('/admin/');
  });
});
