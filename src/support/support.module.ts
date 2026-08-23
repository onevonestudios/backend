import { Module } from '@nestjs/common';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';
import { SupportNotificationService } from './support-notification.service';
import { EmailModule } from '../common/email/email.module';

@Module({
  imports: [EmailModule],
  controllers: [SupportController],
  providers: [SupportService, SupportNotificationService],
  exports: [SupportService],
})
export class SupportModule {}
