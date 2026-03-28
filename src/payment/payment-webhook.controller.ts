import {
  Controller,
  Post,
  Req,
  Headers,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import { PaymentService } from './payment.service';
import { PromotionalCardsService } from '../promotional-cards/promotional-cards.service';
import { Public } from '../common/decorators/public.decorator';
import Stripe from 'stripe';
import type { Request } from 'express';

@Controller('payment')
export class PaymentWebhookController {
  constructor(
    private config: ConfigService,
    private paymentService: PaymentService,
    private promotionalCardsService: PromotionalCardsService,
  ) {}

  @Public()
  @Post('webhook')
  async handleWebhook(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('stripe-signature') signature: string | undefined,
  ) {
    const webhookSecret = this.config.get('STRIPE_WEBHOOK_SECRET');
    if (!webhookSecret) {
      throw new BadRequestException('Stripe webhook secret not configured');
    }

    const rawBody = req.rawBody;
    if (!rawBody) {
      throw new BadRequestException('Raw body required for webhook');
    }

    let event: Stripe.Event;
    const cryptoProvider = Stripe.createSubtleCryptoProvider();
    try {
      event = (await Stripe.webhooks.constructEventAsync(
        rawBody,
        signature!,
        webhookSecret,
        undefined,
        cryptoProvider,
      )) as Stripe.Event;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      throw new BadRequestException(`Webhook signature verification failed: ${message}`);
    }

    if (event.type === 'payment_intent.succeeded') {
      const paymentIntent = event.data.object as Stripe.PaymentIntent;
      const purpose = paymentIntent.metadata?.purpose;

      if (purpose === 'league_registration') {
        await this.paymentService.handlePaymentIntentSucceeded(paymentIntent.id);
      } else if (purpose === 'wallet_deposit') {
        const userId = paymentIntent.metadata?.userId;
        const amountCents =
          paymentIntent.amount_received ?? paymentIntent.amount;
        if (userId && amountCents != null) {
          await this.paymentService.handleWalletDepositSucceeded(
            paymentIntent.id,
            amountCents,
            userId,
          );
        }
      } else if (purpose === 'platform_support') {
        const userId = paymentIntent.metadata?.userId;
        const amountCents = paymentIntent.amount;
        const currency = paymentIntent.currency ?? 'usd';
        if (userId && amountCents != null) {
          await this.paymentService.handleSupportDonationSucceeded(
            paymentIntent.id,
            amountCents,
            userId,
            currency,
          );
        }
      } else if (purpose === 'promotional_card_store') {
        await this.promotionalCardsService.fulfillStoreOrderFromPaymentIntent(paymentIntent);
      } else if (purpose === 'marketplace_listing_purchase') {
        await this.promotionalCardsService.fulfillMarketplacePurchaseFromPaymentIntent(
          paymentIntent,
        );
      }
    } else if (
      event.type === 'payment_intent.canceled' ||
      event.type === 'payment_intent.payment_failed'
    ) {
      const paymentIntent = event.data.object as Stripe.PaymentIntent;
      await this.promotionalCardsService.releaseMarketplaceCheckoutReservationIfPending(
        paymentIntent,
      );
    }

    return { received: true };
  }
}
