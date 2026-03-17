import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  UseGuards,
  Headers,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { WalletService } from './wallet.service';
import { PaymentService } from './payment.service';
import { ConfigService } from '../config/config.service';
import { response } from '../common/utils/response.util';
import { WithdrawRequestDto } from './dto/withdraw-request.dto';
import { ConfirmWithdrawalDto } from './dto/confirm-withdrawal.dto';

@ApiTags('Wallet')
@Controller('wallet')
@SkipThrottle()
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class WalletController {
  constructor(
    private walletService: WalletService,
    private paymentService: PaymentService,
    private config: ConfigService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Get wallet balance and summary' })
  @ApiResponse({ status: 200, description: 'Wallet balance' })
  async getWallet(@CurrentUser() user: any) {
    const balanceCents = await this.walletService.getBalance(user.id);
    return response(
      { balanceCents },
      'Wallet retrieved',
    );
  }

  @Get('transactions')
  @ApiOperation({ summary: 'Get wallet transactions (paginated)' })
  @ApiResponse({ status: 200, description: 'Transaction list' })
  async getTransactions(
    @CurrentUser() user: any,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
  ) {
    const limit = limitStr != null ? parseInt(limitStr, 10) : 50;
    const offset = offsetStr != null ? parseInt(offsetStr, 10) : 0;
    const result = await this.walletService.getTransactions(user.id, {
      limit: Math.min(limit, 100),
      offset: Math.max(0, offset),
    });
    return response(result, 'Transactions retrieved');
  }

  @Post('withdraw/send-otp')
  @ApiOperation({ summary: 'Send withdrawal verification code to account email' })
  @ApiResponse({ status: 200, description: 'Verification code sent' })
  async sendWithdrawalOtp(
    @CurrentUser() user: { id: string },
    @Body() dto: WithdrawRequestDto,
  ) {
    await this.walletService.sendWithdrawalOtp(
      user.id,
      dto.amountCents,
      dto.method,
      dto.email,
    );
    return response(null, 'Verification code sent to your email');
  }

  @Post('withdraw/confirm')
  @ApiOperation({ summary: 'Confirm withdrawal with OTP' })
  @ApiResponse({ status: 200, description: 'Withdrawal request submitted' })
  async confirmWithdrawal(
    @CurrentUser() user: { id: string },
    @Body() dto: ConfirmWithdrawalDto,
  ) {
    const { id, message } = await this.walletService.confirmWithdrawalWithOtp(user.id, dto.otp);
    return response({ id, message }, message);
  }

  @Post('withdraw')
  @ApiOperation({ summary: 'DEPRECATED – Use send-otp + confirm flow instead' })
  @ApiResponse({ status: 410, description: 'Deprecated' })
  async withdraw() {
    throw new BadRequestException(
      'Legacy withdrawal endpoint is deprecated. Use POST /wallet/withdraw/send-otp and POST /wallet/withdraw/confirm instead.',
    );
  }

  @Get('withdrawal-requests')
  @ApiOperation({ summary: 'Get current user withdrawal requests' })
  @ApiResponse({ status: 200, description: 'List of withdrawal requests' })
  async getWithdrawalRequests(@CurrentUser() user: { id: string }) {
    const list = await this.walletService.getWithdrawalRequestsForUser(user.id);
    return response(list, 'Withdrawal requests retrieved');
  }

  @Post('add-funds')
  @ApiOperation({ summary: 'Create Stripe PaymentIntent for wallet top-up' })
  @ApiResponse({ status: 200, description: 'Client secret for Stripe' })
  async addFunds(
    @CurrentUser() user: any,
    @Body() body: { amountCents: number },
    @Headers('Idempotency-Key') idempotencyKey?: string,
  ) {
    const { amountCents } = body;
    if (amountCents == null || amountCents < 100) {
      throw new BadRequestException('amountCents must be at least 100 (e.g. $1)');
    }
    if (!this.config.stripe?.secretKey) {
      throw new BadRequestException('Stripe is not configured');
    }
    const { clientSecret, paymentIntentId } =
      await this.paymentService.createPaymentIntentForWalletDeposit(
        user.id,
        amountCents,
        'usd',
        idempotencyKey,
      );
    return response(
      { clientSecret, paymentIntentId, amountCents },
      'Payment intent created',
    );
  }
}
