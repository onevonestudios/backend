import {
  Controller,
  Post,
  Body,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { PaymentService } from './payment.service';
import { ConfigService } from '../config/config.service';
import { response } from '../common/utils/response.util';

@ApiTags('Payment')
@Controller('payment')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class PaymentController {
  constructor(
    private paymentService: PaymentService,
    private config: ConfigService,
  ) {}

  @Post('support')
  @ApiOperation({ summary: 'Create Stripe PaymentIntent for platform support (donation)' })
  @ApiResponse({ status: 200, description: 'Client secret for Stripe' })
  async supportPlatform(
    @CurrentUser() user: any,
    @Body() body: { amountCents: number },
  ) {
    const { amountCents } = body;
    if (amountCents == null || amountCents < 100) {
      throw new BadRequestException('amountCents must be at least 100 (e.g. $1)');
    }
    if (!this.config.stripe?.secretKey) {
      throw new BadRequestException('Stripe is not configured');
    }
    const { clientSecret, paymentIntentId } =
      await this.paymentService.createPaymentIntentForDonation(
        user.id,
        amountCents,
        'usd',
      );
    return response(
      { clientSecret, paymentIntentId, amountCents },
      'Payment intent created',
    );
  }
}
