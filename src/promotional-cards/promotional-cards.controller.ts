import { Body, Controller, Delete, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { response } from '../common/utils/response.util';
import { PaymentService } from '../payment/payment.service';
import { PromotionalCardsService } from './promotional-cards.service';
import { z } from 'zod';

const storeCheckoutSchema = z.object({ skuId: z.string().cuid() });
const createListingSchema = z.object({
  cardInstanceId: z.string().cuid(),
  priceCents: z.number().int().positive(),
});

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

  @Post('marketplace/listings')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List an owned card on the marketplace' })
  async createListing(@CurrentUser() user: { id: string }, @Body() body: unknown) {
    const dto = createListingSchema.parse(body);
    const data = await this.promotionalCards.createListing(user.id, dto.cardInstanceId, dto.priceCents);
    return response(data, 'Listing created');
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

  @Post('marketplace/listings/:listingId/checkout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Pay for a marketplace listing (Stripe)' })
  async marketplaceCheckout(
    @CurrentUser() user: { id: string },
    @Param('listingId') listingId: string,
  ) {
    const { clientSecret, paymentIntentId } =
      await this.paymentService.createPaymentIntentForMarketplaceListing(listingId, user.id);
    return response({ clientSecret, paymentIntentId }, 'Complete payment to receive the card');
  }
}
