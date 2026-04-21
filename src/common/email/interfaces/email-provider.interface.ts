export interface SendEmailOptions {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  /** Optional CC recipients (SMTP, Resend, SES). */
  cc?: string | string[];
}

export interface IEmailProvider {
  sendEmail(options: SendEmailOptions): Promise<void>;
  isConfigured(): boolean;
}
