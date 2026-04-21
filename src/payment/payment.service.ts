import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import {
  PaymentStatus,
  PromotionalCardListingStatus,
  PromotionalCardStoreOrderStatus,
  RegistrationStatus,
  WalletTransactionType,
} from '@prisma/client';
import { StripeService } from './stripe.service';
import { WalletService } from './wallet.service';
import { PromotionalCardsService } from '../promotional-cards/promotional-cards.service';
import { AnalyticsService } from '../analytics/analytics.service';

@Injectable()
export class PaymentService {
  constructor(
    private prisma: PrismaService,
    private stripeService: StripeService,
    private walletService: WalletService,
    @Inject(forwardRef(() => PromotionalCardsService))
    private promotionalCardsService: PromotionalCardsService,
    private analytics: AnalyticsService,
  ) {}

  async handlePaymentIntentSucceeded(
    stripePaymentIntentId: string,
  ): Promise<void> {
    const payment = await this.prisma.payment.findUnique({
      where: { stripePaymentIntentId },
      include: {
        leagueRegistration: {
          select: { id: true, userId: true, leagueId: true },
        },
      },
    });

    if (!payment) {
      return;
    }

    if (payment.status === PaymentStatus.SUCCEEDED) {
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.SUCCEEDED, paidAt: new Date() },
      });
      await tx.leagueRegistration.update({
        where: { id: payment.leagueRegistrationId },
        data: {
          status: RegistrationStatus.APPROVED,
          approvedAt: new Date(),
        },
      });
    });

    await this.promotionalCardsService.consumeCardAfterSuccessfulPayment(
      payment.leagueRegistrationId,
    );

    const reg = payment.leagueRegistration;
    if (reg?.userId && reg.leagueId) {
      this.analytics.capture(reg.userId, 'League Registration Completed', {
        leagueId: reg.leagueId,
        leagueRegistrationId: reg.id,
        stripePaymentIntentId,
      });
    }
  }

  /**
   * Credit user wallet for a successful Stripe deposit.
   * Idempotent: skips if this payment intent was already processed (prevents double credit on webhook retries).
   * Uses amount_received for partial deposit handling when processor clears a different amount.
   */
  async handleWalletDepositSucceeded(
    stripePaymentIntentId: string,
    amountCents: number,
    userId: string,
  ): Promise<void> {
    const existing = await this.prisma.walletTransaction.findFirst({
      where: {
        referenceType: 'StripePaymentIntent',
        referenceId: stripePaymentIntentId,
      },
    });
    if (existing) {
      return;
    }

    await this.walletService.addFunds(
      userId,
      amountCents,
      WalletTransactionType.DEPOSIT,
      'StripePaymentIntent',
      stripePaymentIntentId,
    );

    this.analytics.capture(userId, 'Add Funds Completed', {
      amountCents,
      stripePaymentIntentId,
    });
  }

  async handleSupportDonationSucceeded(
    stripePaymentIntentId: string,
    amountCents: number,
    userId: string,
    currency: string = 'usd',
  ): Promise<void> {
    await this.prisma.supportDonation.create({
      data: {
        userId,
        amountCents,
        currency,
        stripePaymentIntentId,
      },
    });
  }

  async createPaymentIntentForLeagueRegistration(
    leagueRegistrationId: string,
    amountCents: number,
    currency: string,
    userId: string,
  ): Promise<{ clientSecret: string; paymentIntentId: string }> {
    if (!this.stripeService.isConfigured()) {
      throw new Error('Stripe is not configured');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, firstName: true, lastName: true, profile: { select: { displayName: true } } },
    });
    const customerName =
      user?.profile?.displayName ||
      [user?.firstName, user?.lastName].filter(Boolean).join(' ') ||
      null;
    const customer = user
      ? { email: user.email ?? null, name: customerName }
      : undefined;

    const { clientSecret, paymentIntentId } =
      await this.stripeService.createPaymentIntent(
        amountCents,
        currency,
        {
          leagueRegistrationId,
          userId,
          purpose: 'league_registration',
        },
        customer,
      );

    await this.prisma.payment.updateMany({
      where: { leagueRegistrationId },
      data: { stripePaymentIntentId: paymentIntentId },
    });

    return { clientSecret, paymentIntentId };
  }

  async createPaymentIntentForWalletDeposit(
    userId: string,
    amountCents: number,
    currency: string = 'usd',
    idempotencyKey?: string,
  ): Promise<{ clientSecret: string; paymentIntentId: string }> {
    if (!this.stripeService.isConfigured()) {
      throw new Error('Stripe is not configured');
    }

    if (idempotencyKey?.trim()) {
      const existing = await this.prisma.idempotencyRecord.findUnique({
        where: { idempotencyKey: idempotencyKey.trim() },
      });
      if (existing) {
        if (existing.userId !== userId || existing.amountCents !== amountCents) {
          throw new ConflictException(
            'Idempotency key was already used for a different request',
          );
        }
        return {
          clientSecret: existing.clientSecret,
          paymentIntentId: existing.paymentIntentId,
        };
      }
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, firstName: true, lastName: true, profile: { select: { displayName: true } } },
    });
    const customerName =
      user?.profile?.displayName ||
      [user?.firstName, user?.lastName].filter(Boolean).join(' ') ||
      null;
    const customer = user
      ? { email: user.email ?? null, name: customerName }
      : undefined;

    const { clientSecret, paymentIntentId } =
      await this.stripeService.createPaymentIntent(
        amountCents,
        currency,
        { userId, purpose: 'wallet_deposit' },
        customer,
      );

    if (idempotencyKey?.trim()) {
      try {
        await this.prisma.idempotencyRecord.create({
          data: {
            idempotencyKey: idempotencyKey.trim(),
            userId,
            operation: 'wallet_add_funds',
            amountCents,
            clientSecret,
            paymentIntentId,
          },
        });
      } catch (err: unknown) {
        const prismaErr = err as { code?: string };
        if (prismaErr.code === 'P2002') {
          const existing = await this.prisma.idempotencyRecord.findUnique({
            where: { idempotencyKey: idempotencyKey.trim() },
          });
          if (existing && existing.userId === userId && existing.amountCents === amountCents) {
            return {
              clientSecret: existing.clientSecret,
              paymentIntentId: existing.paymentIntentId,
            };
          }
          throw new ConflictException(
            'Idempotency key was already used for a different request',
          );
        }
        throw err;
      }
    }

    return { clientSecret, paymentIntentId };
  }

  async createPaymentIntentForDonation(
    userId: string,
    amountCents: number,
    currency: string = 'usd',
  ): Promise<{ clientSecret: string; paymentIntentId: string }> {
    if (!this.stripeService.isConfigured()) {
      throw new Error('Stripe is not configured');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, firstName: true, lastName: true, profile: { select: { displayName: true } } },
    });
    const customerName =
      user?.profile?.displayName ||
      [user?.firstName, user?.lastName].filter(Boolean).join(' ') ||
      null;
    const customer = user
      ? { email: user.email ?? null, name: customerName }
      : undefined;

    return this.stripeService.createPaymentIntent(
      amountCents,
      currency,
      { userId, purpose: 'platform_support' },
      customer,
    );
  }

  async getPaymentByStripePaymentIntentId(stripePaymentIntentId: string) {
    return this.prisma.payment.findUnique({
      where: { stripePaymentIntentId },
      include: { leagueRegistration: true },
    });
  }

  /**
   * Confirm payment for a league registration by syncing status from Stripe.
   * Use when Stripe shows succeeded but our DB was not updated (e.g. webhook missed).
   * Only updates Payment to SUCCEEDED; does not approve the registration.
   */
  async confirmPaymentForLeagueRegistration(
    registrationId: string,
  ): Promise<{ updated: boolean }> {
    const payment = await this.prisma.payment.findUnique({
      where: { leagueRegistrationId: registrationId },
    });

    if (!payment) {
      throw new NotFoundException('No payment found for this registration');
    }

    if (payment.status === PaymentStatus.SUCCEEDED) {
      return { updated: false };
    }

    if (!payment.stripePaymentIntentId) {
      throw new BadRequestException(
        'Payment has no Stripe PaymentIntent; cannot confirm from Stripe',
      );
    }

    const intent = await this.stripeService.retrievePaymentIntent(
      payment.stripePaymentIntentId,
    );

    if (intent.status !== 'succeeded') {
      throw new BadRequestException(
        `Stripe payment status is "${intent.status}", not succeeded. Cannot mark as paid.`,
      );
    }

    await this.prisma.payment.update({
      where: { id: payment.id },
      data: { status: PaymentStatus.SUCCEEDED, paidAt: new Date() },
    });

    return { updated: true };
  }

  async confirmPromotionalCardStoreOrder(
    orderId: string,
  ): Promise<{ updated: boolean }> {
    const order = await this.prisma.promotionalCardStoreOrder.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException('Store order not found');
    }

    if (order.status === PromotionalCardStoreOrderStatus.SUCCEEDED) {
      return { updated: false };
    }

    if (!order.stripePaymentIntentId) {
      throw new BadRequestException(
        'Store order has no Stripe PaymentIntent; cannot confirm from Stripe',
      );
    }

    const intent = await this.stripeService.retrievePaymentIntent(
      order.stripePaymentIntentId,
    );

    if (intent.status !== 'succeeded') {
      throw new BadRequestException(
        `Stripe payment status is "${intent.status}", not succeeded. Cannot mark as paid.`,
      );
    }

    await this.promotionalCardsService.fulfillStoreOrderFromPaymentIntent(intent);

    return { updated: true };
  }

  async cancelPendingPromotionalCardStoreOrder(
    orderId: string,
    userId: string,
  ): Promise<{ deleted: boolean; fulfilled: boolean }> {
    const order = await this.prisma.promotionalCardStoreOrder.findUnique({
      where: { id: orderId },
    });

    if (!order || order.userId !== userId) {
      throw new NotFoundException('Store order not found');
    }

    if (order.status === PromotionalCardStoreOrderStatus.SUCCEEDED) {
      return { deleted: false, fulfilled: true };
    }

    if (order.status !== PromotionalCardStoreOrderStatus.PENDING) {
      throw new BadRequestException('Only pending store orders can be removed');
    }

    if (order.stripePaymentIntentId) {
      const intent = await this.stripeService.retrievePaymentIntent(
        order.stripePaymentIntentId,
      );

      if (intent.status === 'succeeded') {
        await this.promotionalCardsService.fulfillStoreOrderFromPaymentIntent(intent);
        return { deleted: false, fulfilled: true };
      }

      if (intent.status !== 'canceled') {
        await this.stripeService.cancelPaymentIntent(order.stripePaymentIntentId);
      }
    }

    await this.prisma.promotionalCardStoreOrder.delete({
      where: { id: order.id },
    });

    return { deleted: true, fulfilled: false };
  }

  async getSupportDonationsForAdmin(params: {
    userId?: string;
    dateFrom?: Date;
    dateTo?: Date;
    limit?: number;
    offset?: number;
  }) {
    const { userId, dateFrom, dateTo, limit = 50, offset = 0 } = params;
    const where: { userId?: string; createdAt?: { gte?: Date; lte?: Date } } = {};
    if (userId) {
      where.userId = userId;
    }
    if (dateFrom || dateTo) {
      where.createdAt = {};
      if (dateFrom) {
        where.createdAt.gte = dateFrom;
      }
      if (dateTo) {
        where.createdAt.lte = dateTo;
      }
    }

    const [items, total] = await Promise.all([
      this.prisma.supportDonation.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: Math.min(limit, 100),
        skip: offset,
        include: {
          user: {
            select: {
              id: true,
              email: true,
              profile: { select: { displayName: true } },
            },
          },
        },
      }),
      this.prisma.supportDonation.count({ where }),
    ]);

    const totalAmountCents = await this.prisma.supportDonation.aggregate({
      where,
      _sum: { amountCents: true },
    });

    return {
      items,
      total,
      totalAmountCents: totalAmountCents._sum.amountCents ?? 0,
    };
  }

  async createPaymentIntentForPromotionalCardStoreOrder(
    orderId: string,
    userId: string,
  ): Promise<{ clientSecret: string; paymentIntentId: string }> {
    if (!this.stripeService.isConfigured()) {
      throw new Error('Stripe is not configured');
    }

    const order = await this.prisma.promotionalCardStoreOrder.findUnique({
      where: { id: orderId },
      include: { sku: true },
    });
    if (!order || order.userId !== userId) {
      throw new NotFoundException('Order not found');
    }
    if (order.status !== PromotionalCardStoreOrderStatus.PENDING) {
      throw new BadRequestException('Order is not pending payment');
    }
    if (order.amountCents < 50) {
      throw new BadRequestException('Order amount is below Stripe minimum (50 cents)');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, firstName: true, lastName: true, profile: { select: { displayName: true } } },
    });
    const customerName =
      user?.profile?.displayName ||
      [user?.firstName, user?.lastName].filter(Boolean).join(' ') ||
      null;
    const customer = user
      ? { email: user.email ?? null, name: customerName }
      : undefined;

    const { clientSecret, paymentIntentId } = await this.stripeService.createPaymentIntent(
      order.amountCents,
      order.currency ?? 'usd',
      {
        userId,
        purpose: 'promotional_card_store',
        orderId,
      },
      customer,
    );

    await this.prisma.promotionalCardStoreOrder.update({
      where: { id: orderId },
      data: { stripePaymentIntentId: paymentIntentId },
    });

    return { clientSecret, paymentIntentId };
  }

  async createPaymentIntentForMarketplaceListing(
    listingId: string,
    buyerId: string,
  ): Promise<{ clientSecret: string; paymentIntentId: string }> {
    if (!this.stripeService.isConfigured()) {
      throw new Error('Stripe is not configured');
    }

    const now = new Date();
    const listing = await this.prisma.promotionalCardMarketplaceListing.findFirst({
      where: {
        id: listingId,
        status: PromotionalCardListingStatus.ACTIVE,
        OR: [{ listingEndsAt: null }, { listingEndsAt: { gt: now } }],
      },
      include: { seller: true },
    });
    if (!listing || listing.sellerId === buyerId) {
      throw new NotFoundException('Listing not found');
    }
    if (listing.priceCents < 50) {
      throw new BadRequestException('Price is below Stripe minimum (50 cents)');
    }

    const ttlMs = Number(process.env.MARKETPLACE_CHECKOUT_TTL_MS ?? 900000);
    const reservedUntil = new Date(Date.now() + ttlMs);

    if (
      listing.buyerId &&
      listing.buyerId !== buyerId &&
      listing.checkoutReservedUntil &&
      listing.checkoutReservedUntil > now
    ) {
      throw new ConflictException('This listing is reserved for checkout by another buyer');
    }

    if (
      listing.buyerId === buyerId &&
      listing.checkoutReservedUntil &&
      listing.checkoutReservedUntil > now &&
      listing.stripePaymentIntentId
    ) {
      const pi = await this.stripeService.retrievePaymentIntent(listing.stripePaymentIntentId);
      if (
        pi.status === 'requires_payment_method' ||
        pi.status === 'requires_confirmation' ||
        pi.status === 'processing' ||
        pi.status === 'requires_action'
      ) {
        await this.prisma.promotionalCardMarketplaceListing.update({
          where: { id: listingId },
          data: { checkoutReservedUntil: reservedUntil },
        });
        return {
          clientSecret: pi.client_secret!,
          paymentIntentId: listing.stripePaymentIntentId,
        };
      }
    }

    const fee = Math.floor(
      (listing.priceCents * Number(process.env.MARKETPLACE_PLATFORM_FEE_BPS ?? 1000)) / 10000,
    );

    const user = await this.prisma.user.findUnique({
      where: { id: buyerId },
      select: { email: true, firstName: true, lastName: true, profile: { select: { displayName: true } } },
    });
    const customerName =
      user?.profile?.displayName ||
      [user?.firstName, user?.lastName].filter(Boolean).join(' ') ||
      null;
    const customer = user
      ? { email: user.email ?? null, name: customerName }
      : undefined;

    const { clientSecret, paymentIntentId } = await this.stripeService.createPaymentIntent(
      listing.priceCents,
      listing.currency ?? 'usd',
      {
        userId: buyerId,
        purpose: 'marketplace_listing_purchase',
        listingId,
      },
      customer,
    );

    await this.prisma.promotionalCardMarketplaceListing.update({
      where: { id: listingId },
      data: {
        buyerId,
        platformFeeCents: fee,
        checkoutReservedUntil: reservedUntil,
        stripePaymentIntentId: paymentIntentId,
      },
    });

    return { clientSecret, paymentIntentId };
  }
}
