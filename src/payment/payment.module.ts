import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '../config/config.module';
import { PromotionalCardsModule } from '../promotional-cards/promotional-cards.module';
import { DatabaseModule } from '../database/database.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { StripeService } from './stripe.service';
import { WalletService } from './wallet.service';
import { PaymentService } from './payment.service';
import { WalletController } from './wallet.controller';
import { PaymentController } from './payment.controller';
import { PaymentWebhookController } from './payment-webhook.controller';
import { AdminAnalyticsController } from './admin-analytics.controller';
import { AdminReportingController } from './admin-reporting.controller';
import { AdminWalletController } from './admin-wallet.controller';

@Module({
  imports: [
    ConfigModule,
    DatabaseModule,
    AuditModule,
    NotificationsModule,
    forwardRef(() => PromotionalCardsModule),
  ],
  controllers: [
    WalletController,
    PaymentController,
    PaymentWebhookController,
    AdminAnalyticsController,
    AdminReportingController,
    AdminWalletController,
  ],
  providers: [StripeService, WalletService, PaymentService],
  exports: [StripeService, WalletService, PaymentService],
})
export class PaymentModule {}
