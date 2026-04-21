import { z } from 'zod';

export const contactFormSchema = z
  .object({
    name: z.string().min(1).max(200),
    email: z.string().email().max(320),
    subject: z.string().max(300).optional(),
    message: z.string().min(1).max(10_000),
  })
  .strict()
  .transform((data) => ({
    name: data.name.trim(),
    email: data.email.trim(),
    subject: (data.subject ?? '').trim(),
    message: data.message.trim(),
  }));

export type ContactFormDto = z.infer<typeof contactFormSchema>;
