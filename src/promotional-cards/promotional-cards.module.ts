import { Module, forwardRef } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentModule } from '../payment/payment.module';
import { PromotionalCardsService } from './promotional-cards.service';
import { PromotionalCardsController } from './promotional-cards.controller';
import { AdminPromotionalMarketplaceRatesController } from './admin-promotional-marketplace-rates.controller';

@Module({
  imports: [
    DatabaseModule,
    NotificationsModule,
    forwardRef(() => PaymentModule),
  ],
  controllers: [PromotionalCardsController, AdminPromotionalMarketplaceRatesController],
  providers: [PromotionalCardsService],
  exports: [PromotionalCardsService],
})
export class PromotionalCardsModule {}
