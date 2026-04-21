import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { EmailService } from '../common/email/email.service';
import type { ContactFormDto } from './dto/contact-form.dto';

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

@Injectable()
export class ContactService {
  private readonly logger = new Logger(ContactService.name);

  constructor(
    private readonly emailService: EmailService,
    private readonly configService: ConfigService,
  ) {}

  async submitInquiry(dto: ContactFormDto): Promise<void> {
    const { to, cc } = this.configService.contactForm;
    const subjectLine = dto.subject ? dto.subject : 'Website contact form';
    const subject = `[Contact] ${subjectLine}`;

    const safeName = escapeHtml(dto.name);
    const safeEmail = escapeHtml(dto.email);
    const safeSubject = escapeHtml(dto.subject || '—');
    const safeMessageHtml = dto.message
      .split(/\r?\n/)
      .map((line) => escapeHtml(line))
      .join('<br/>');

    const html = `
      <p>A new message was submitted from the website contact form.</p>
      <table style="border-collapse:collapse">
        <tr><td style="padding:4px 12px 4px 0;font-weight:bold">Name</td><td>${safeName}</td></tr>
        <tr><td style="padding:4px 12px 4px 0;font-weight:bold">Reply to</td><td><a href="mailto:${encodeURIComponent(dto.email)}">${safeEmail}</a></td></tr>
        <tr><td style="padding:4px 12px 4px 0;font-weight:bold">Subject</td><td>${safeSubject}</td></tr>
      </table>
      <p style="margin-top:16px;font-weight:bold">Message</p>
      <p style="margin:0">${safeMessageHtml}</p>
    `;

    const text = [
      'New website contact form submission',
      '',
      `Name: ${dto.name}`,
      `Email: ${dto.email}`,
      `Subject: ${dto.subject || '—'}`,
      '',
      dto.message,
    ].join('\n');

    await this.emailService.sendEmail(to, subject, html, text, cc);
    this.logger.log(`Contact form email sent to ${to}`);
  }
}
