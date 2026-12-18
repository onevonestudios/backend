import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkillTier, TierType, UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { response } from '../common/utils/response.util';
import { PaymentService } from '../payment/payment.service';
import { PromotionalCardsService } from './promotional-cards.service';
import { z } from 'zod';

const storeCheckoutSchema = z.object({ skuId: z.string().cuid() });
const sendListingOtpSchema = z.object({
  cardInstanceId: z.string().cuid(),
  priceCoins: z.number().int().positive().max(1_000_000).optional(),
  /** @deprecated Use priceCoins. Treated as coins if priceCoins is omitted. */
  priceDollars: z.number().positive().max(1_000_000).optional(),
  /** Hours until auto-unlist if unsold; omit or null = until seller cancels */
  listingWindowHours: z.number().int().min(1).max(8760).optional().nullable(),
}).refine((v) => v.priceCoins != null || v.priceDollars != null, {
  message: 'priceCoins is required',
});
const otpBodySchema = z.object({
  otp: z.string().regex(/^\d{6}$/, 'OTP must be 6 digits'),
});
const adminCatalogCreateSchema = z.object({
  skillTier: z.nativeEnum(SkillTier),
  tierType: z.nativeEnum(TierType),
  label: z.string().trim().min(1).max(120).nullable().optional(),
  isActive: z.boolean().optional(),
  priceCoins: z.number().int().nonnegative(),
  currency: z.string().trim().min(3).max(10).optional(),
  skuActive: z.boolean().optional(),
});
const adminCatalogUpdateSchema = z.object({
  label: z.string().trim().min(1).max(120).nullable().optional(),
  isActive: z.boolean().optional(),
  priceCoins: z.number().int().nonnegative().optional(),
  currency: z.string().trim().min(3).max(10).optional(),
  skuActive: z.boolean().optional(),
});

@ApiTags('Promotional cards')
@Controller('promotional-cards')
export class PromotionalCardsController {
  constructor(
    private readonly promotionalCards: PromotionalCardsService,
    private readonly paymentService: PaymentService,
  ) {}

  @Get('admin/catalog')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_PROMOTIONAL_CARDS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List promotional card catalog entries for admin' })
  async getAdminCatalog() {
    const data = await this.promotionalCards.getAdminCatalog();
    return response(data, 'Promotional card catalog loaded');
  }

  @Post('admin/catalog')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_PROMOTIONAL_CARDS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Create promotional card catalog entry (Admin only)',
  })
  async createAdminCatalogEntry(@Body() body: unknown) {
    const dto = adminCatalogCreateSchema.parse(body);
    const data = await this.promotionalCards.createAdminCatalogEntry(dto);
    return response(data, 'Promotional card catalog entry created');
  }

  @Patch('admin/catalog/:id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_PROMOTIONAL_CARDS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Update promotional card catalog entry (Admin only)',
  })
  async updateAdminCatalogEntry(
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const dto = adminCatalogUpdateSchema.parse(body);
    const data = await this.promotionalCards.updateAdminCatalogEntry(id, dto);
    return response(data, 'Promotional card catalog entry updated');
  }

  @Delete('admin/catalog/:id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_PROMOTIONAL_CARDS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Delete promotional card catalog entry (Admin only)',
  })
  async deleteAdminCatalogEntry(@Param('id') id: string) {
    const data = await this.promotionalCards.deleteAdminCatalogEntry(id);
    return response(data, 'Promotional card catalog entry deleted');
  }

  @Get('admin/instances')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_PROMOTIONAL_CARDS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List issued promotional card instances for admin' })
  async getAdminInstances() {
    const data = await this.promotionalCards.getAdminCardInstances();
    return response(data, 'Promotional card instances loaded');
  }

  @Patch('admin/instances/:id/void')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_PROMOTIONAL_CARDS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Void promotional card instance (Admin only)' })
  async voidAdminInstance(@Param('id') id: string) {
    const data = await this.promotionalCards.voidAdminCardInstance(id);
    return response(data, 'Promotional card instance voided');
  }

  @Get('admin/marketplace')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_PROMOTIONAL_CARDS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'List promotional card marketplace listings for admin',
  })
  async getAdminMarketplace() {
    const data = await this.promotionalCards.getAdminMarketplaceListings();
    return response(data, 'Marketplace listings loaded');
  }

  @Patch('admin/marketplace/:id/cancel')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_PROMOTIONAL_CARDS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Cancel marketplace listing (Admin only)' })
  async cancelAdminMarketplace(@Param('id') id: string) {
    const data = await this.promotionalCards.cancelAdminMarketplaceListing(id);
    return response(data, 'Marketplace listing cancelled');
  }

  @Get('admin/store-orders')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_PROMOTIONAL_CARDS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List promotional card store orders for admin' })
  async getAdminStoreOrders() {
    const data = await this.promotionalCards.getAdminStoreOrders();
    return response(data, 'Store orders loaded');
  }

  @Patch('admin/store-orders/:id/reverify')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_PROMOTIONAL_CARDS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Reverify a pending promotional card store order against Stripe',
  })
  async reverifyAdminStoreOrder(@Param('id') id: string) {
    const data = await this.paymentService.confirmPromotionalCardStoreOrder(id);
    return response(data, 'Store order reverified');
  }

  @Public()
  @Get('catalog')
  @ApiOperation({
    summary: 'List active promotional card catalog entries and store SKUs',
  })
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
  @ApiOperation({
    summary: 'Verify a promotional card by its public code (embedded in QR)',
  })
  async verifyByCode(@Param('code') code: string) {
    const data = await this.promotionalCards.verifyCardByCode(code);
    return response(
      data,
      data.valid
        ? 'Promotional card verified'
        : 'Invalid or unknown verification code',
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
    summary:
      'Allowed list price range (from admin rate card) and max listing window for an owned card',
  })
  async getListingQuote(
    @CurrentUser() user: { id: string },
    @Param('cardInstanceId') cardInstanceId: string,
  ) {
    const data = await this.promotionalCards.getListingQuoteForCard(
      user.id,
      cardInstanceId,
    );
    return response(data, 'Listing quote loaded');
  }

  @Post('store/checkout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Create store order and Stripe PaymentIntent for a SKU',
  })
  async storeCheckout(
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ) {
    const { skuId } = storeCheckoutSchema.parse(body);
    const { order } = await this.promotionalCards.createStoreOrder(
      user.id,
      skuId,
    );
    const { clientSecret, paymentIntentId } =
      await this.paymentService.createPaymentIntentForPromotionalCardStoreOrder(
        order.id,
        user.id,
      );
    return response(
      { orderId: order.id, clientSecret, paymentIntentId },
      'Complete payment to receive your card',
    );
  }

  @Delete('store/orders/:orderId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Cancel an abandoned pending promotional card store order',
  })
  async cancelStoreOrder(
    @CurrentUser() user: { id: string },
    @Param('orderId') orderId: string,
  ) {
    const data =
      await this.paymentService.cancelPendingPromotionalCardStoreOrder(
        orderId,
        user.id,
      );
    return response(data, 'Store order cleaned up');
  }

  @Post('marketplace/listings/send-otp')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Send email OTP before listing a card on the marketplace',
  })
  async sendListingOtp(
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ) {
    const dto = sendListingOtpSchema.parse(body);
    const data = await this.promotionalCards.sendListingOtp(
      user.id,
      dto.cardInstanceId,
      dto.priceCoins ?? Math.round(dto.priceDollars ?? 0),
      dto.listingWindowHours,
    );
    return response(data, 'Verification code sent to your email');
  }

  @Post('marketplace/listings/confirm')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Confirm listing OTP and create marketplace listing',
  })
  async confirmListingOtp(
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ) {
    const { otp } = otpBodySchema.parse(body);
    const data = await this.promotionalCards.confirmListingOtp(user.id, otp);
    return response(data, 'Listing created');
  }

  @Post('marketplace/listings/:listingId/buy/send-otp')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Send email OTP before paying for a marketplace listing',
  })
  async sendBuyOtp(
    @CurrentUser() user: { id: string },
    @Param('listingId') listingId: string,
  ) {
    const data = await this.promotionalCards.sendBuyOtp(user.id, listingId);
    return response(data, 'Verification code sent to your email');
  }

  @Post('marketplace/listings/:listingId/buy/confirm')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary:
      'Confirm buy OTP and create Stripe PaymentIntent for marketplace listing',
  })
  async confirmBuyOtp(
    @CurrentUser() user: { id: string },
    @Param('listingId') listingId: string,
    @Body() body: unknown,
  ) {
    const { otp } = otpBodySchema.parse(body);
    await this.promotionalCards.consumeBuyOtpForMarketplacePurchase(
      user.id,
      listingId,
      otp,
    );
    const data = await this.promotionalCards.purchaseListingWithCoins(
      listingId,
      user.id,
    );
    return response(data, 'Card purchased with coins');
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
