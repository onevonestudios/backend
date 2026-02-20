import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import {
  PaymentStatus,
  RegistrationStatus,
  WalletTransactionType,
} from '@prisma/client';
import { StripeService } from './stripe.service';
import { WalletService } from './wallet.service';

@Injectable()
export class PaymentService {
  constructor(
    private prisma: PrismaService,
    private stripeService: StripeService,
    private walletService: WalletService,
  ) {}

  async handlePaymentIntentSucceeded(
    stripePaymentIntentId: string,
  ): Promise<void> {
    const payment = await this.prisma.payment.findUnique({
      where: { stripePaymentIntentId },
      include: { leagueRegistration: true },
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
  }

  async handleWalletDepositSucceeded(
    stripePaymentIntentId: string,
    amountCents: number,
    userId: string,
  ): Promise<void> {
    await this.walletService.addFunds(
      userId,
      amountCents,
      WalletTransactionType.DEPOSIT,
      'StripePaymentIntent',
      stripePaymentIntentId,
    );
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
      { userId, purpose: 'wallet_deposit' },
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
}
