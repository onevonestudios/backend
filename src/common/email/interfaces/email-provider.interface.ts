export interface SendEmailOptions {
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
}

export interface IEmailProvider {
  sendEmail(options: SendEmailOptions): Promise<void>;
  isConfigured(): boolean;
}
