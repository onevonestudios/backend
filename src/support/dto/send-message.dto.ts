import { z } from 'zod';

export const sendMessageSchema = z.object({
  body: z.string().min(1).max(10000),
});

export type SendMessageDto = z.infer<typeof sendMessageSchema>;
