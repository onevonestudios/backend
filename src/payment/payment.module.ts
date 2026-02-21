import { Module } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { DatabaseModule } from '../database/database.module';
import { StripeService } from './stripe.service';
import { WalletService } from './wallet.service';
import { PaymentService } from './payment.service';
import { WalletController } from './wallet.controller';
import { PaymentWebhookController } from './payment-webhook.controller';
import { AdminAnalyticsController } from './admin-analytics.controller';
import { AdminReportingController } from './admin-reporting.controller';

@Module({
  imports: [ConfigModule, DatabaseModule],
  controllers: [
    WalletController,
    PaymentWebhookController,
    AdminAnalyticsController,
    AdminReportingController,
  ],
  providers: [StripeService, WalletService, PaymentService],
  exports: [StripeService, WalletService, PaymentService],
})
export class PaymentModule {}
