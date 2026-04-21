import { BadRequestException, Body, Controller, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../common/decorators/public.decorator';
import { response } from '../common/utils/response.util';
import type { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { ContactService } from './contact.service';
import { contactFormSchema } from './dto/contact-form.dto';

@ApiTags('Contact')
@Controller('contact')
@Throttle({ default: { limit: 5, ttl: 60000 } })
export class ContactController {
  constructor(private readonly contactService: ContactService) {}

  @Public()
  @Post()
  @ApiOperation({ summary: 'Submit website contact form (email only, no persistence)' })
  @ApiResponse({ status: 201, description: 'Message relayed by email' })
  async submit(@Body() body: unknown): Promise<ApiResponseInterface<{ ok: true }>> {
    const parsed = contactFormSchema.safeParse(body);
    if (!parsed.success) {
      const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      throw new BadRequestException(msg);
    }
    await this.contactService.submitInquiry(parsed.data);
    return response({ ok: true as const }, 'Your message has been sent. We will get back to you soon.');
  }
}
