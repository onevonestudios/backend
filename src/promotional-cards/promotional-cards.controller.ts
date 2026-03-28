import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { response } from '../common/utils/response.util';
import { PaymentService } from '../payment/payment.service';
import { PromotionalCardsService } from './promotional-cards.service';
import { z } from 'zod';

const storeCheckoutSchema = z.object({ skuId: z.string().cuid() });
const sendListingOtpSchema = z.object({
  cardInstanceId: z.string().cuid(),
  /** USD, e.g. 12.99 */
  priceDollars: z.number().positive().max(1_000_000),
  /** Hours until auto-unlist if unsold; omit or null = until seller cancels */
  listingWindowHours: z.number().int().min(1).max(8760).optional().nullable(),
});
const otpBodySchema = z.object({ otp: z.string().regex(/^\d{6}$/, 'OTP must be 6 digits') });

@ApiTags('Promotional cards')
@Controller('promotional-cards')
export class PromotionalCardsController {
  constructor(
    private readonly promotionalCards: PromotionalCardsService,
    private readonly paymentService: PaymentService,
  ) {}

  @Public()
  @Get('catalog')
  @ApiOperation({ summary: 'List active promotional card catalog entries and store SKUs' })
  async getCatalog() {
    const data = await this.promotionalCards.getCatalog();
    return response(data, 'Catalog loaded');
  }

  @Public()
  @Get('marketplace')
  @ApiOperation({ summary: 'List active marketplace listings' })
  async getMarketplace() {
    const data = await this.promotionalCards.listActiveMarketplace();
    return response(data, 'Marketplace listings loaded');
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @Get('verify/:code')
  @ApiOperation({ summary: 'Verify a promotional card by its public code (embedded in QR)' })
  async verifyByCode(@Param('code') code: string) {
    const data = await this.promotionalCards.verifyCardByCode(code);
    return response(
      data,
      data.valid ? 'Promotional card verified' : 'Invalid or unknown verification code',
    );
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Current user promotional card inventory' })
  async getMyCards(@CurrentUser() user: { id: string }) {
    const data = await this.promotionalCards.getMyCards(user.id);
    return response(data, 'Your promotional cards');
  }

  @Get('marketplace/listing-quote/:cardInstanceId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Allowed list price range (from admin rate card) and max listing window for an owned card',
  })
  async getListingQuote(
    @CurrentUser() user: { id: string },
    @Param('cardInstanceId') cardInstanceId: string,
  ) {
    const data = await this.promotionalCards.getListingQuoteForCard(user.id, cardInstanceId);
    return response(data, 'Listing quote loaded');
  }

  @Post('store/checkout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Create store order and Stripe PaymentIntent for a SKU' })
  async storeCheckout(
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ) {
    const { skuId } = storeCheckoutSchema.parse(body);
    const { order } = await this.promotionalCards.createStoreOrder(user.id, skuId);
    const { clientSecret, paymentIntentId } =
      await this.paymentService.createPaymentIntentForPromotionalCardStoreOrder(order.id, user.id);
    return response(
      { orderId: order.id, clientSecret, paymentIntentId },
      'Complete payment to receive your card',
    );
  }

  @Post('marketplace/listings/send-otp')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Send email OTP before listing a card on the marketplace' })
  async sendListingOtp(@CurrentUser() user: { id: string }, @Body() body: unknown) {
    const dto = sendListingOtpSchema.parse(body);
    const data = await this.promotionalCards.sendListingOtp(
      user.id,
      dto.cardInstanceId,
      dto.priceDollars,
      dto.listingWindowHours,
    );
    return response(data, 'Verification code sent to your email');
  }

  @Post('marketplace/listings/confirm')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Confirm listing OTP and create marketplace listing' })
  async confirmListingOtp(@CurrentUser() user: { id: string }, @Body() body: unknown) {
    const { otp } = otpBodySchema.parse(body);
    const data = await this.promotionalCards.confirmListingOtp(user.id, otp);
    return response(data, 'Listing created');
  }

  @Post('marketplace/listings/:listingId/buy/send-otp')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Send email OTP before paying for a marketplace listing' })
  async sendBuyOtp(@CurrentUser() user: { id: string }, @Param('listingId') listingId: string) {
    const data = await this.promotionalCards.sendBuyOtp(user.id, listingId);
    return response(data, 'Verification code sent to your email');
  }

  @Post('marketplace/listings/:listingId/buy/confirm')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Confirm buy OTP and create Stripe PaymentIntent for marketplace listing' })
  async confirmBuyOtp(
    @CurrentUser() user: { id: string },
    @Param('listingId') listingId: string,
    @Body() body: unknown,
  ) {
    const { otp } = otpBodySchema.parse(body);
    await this.promotionalCards.consumeBuyOtpForMarketplacePurchase(user.id, listingId, otp);
    const data = await this.paymentService.createPaymentIntentForMarketplaceListing(listingId, user.id);
    return response(data, 'Complete payment to receive the card');
  }

  @Delete('marketplace/listings/:listingId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Cancel an active marketplace listing' })
  async cancelListing(
    @CurrentUser() user: { id: string },
    @Param('listingId') listingId: string,
  ) {
    await this.promotionalCards.cancelListing(user.id, listingId);
    return response({ ok: true }, 'Listing cancelled');
  }

}
