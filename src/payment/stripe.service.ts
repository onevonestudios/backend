import { Injectable } from '@nestjs/common';
import { ConfigService } from '../config/config.service';
import Stripe from 'stripe';

@Injectable()
export class StripeService {
  private stripe: Stripe | null = null;

  constructor(private config: ConfigService) {
    const secretKey = this.config.get('STRIPE_SECRET_KEY');
    if (secretKey) {
      this.stripe = new Stripe(secretKey, { apiVersion: '2025-02-24.acacia' });
    }
  }

  isConfigured(): boolean {
    return this.stripe != null;
  }

  getClient(): Stripe {
    if (!this.stripe) {
      throw new Error('Stripe is not configured');
    }
    return this.stripe;
  }

  async createPaymentIntent(
    amountCents: number,
    currency: string,
    metadata: Record<string, string>,
    customer?: { email: string | null; name: string | null },
  ): Promise<{ clientSecret: string; paymentIntentId: string }> {
    const stripe = this.getClient();
    const meta = { ...metadata };
    if (customer?.email) {
      meta.customerEmail = customer.email;
    }
    if (customer?.name) {
      meta.customerName = customer.name;
    }
    const paymentIntent = await stripe.paymentIntents.create({
      amount: amountCents,
      currency: currency.toLowerCase(),
      automatic_payment_methods: { enabled: true },
      metadata: meta,
      ...(customer?.email && { receipt_email: customer.email }),
    });
    return {
      clientSecret: paymentIntent.client_secret!,
      paymentIntentId: paymentIntent.id,
    };
  }

  async retrievePaymentIntent(paymentIntentId: string): Promise<Stripe.PaymentIntent> {
    const stripe = this.getClient();
    return stripe.paymentIntents.retrieve(paymentIntentId);
  }

  async cancelPaymentIntent(paymentIntentId: string): Promise<Stripe.PaymentIntent> {
    const stripe = this.getClient();
    return stripe.paymentIntents.cancel(paymentIntentId);
  }
}
