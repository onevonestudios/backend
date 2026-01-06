import { Module } from '@nestjs/common';
import { EmailService } from './email.service';
import { TemplateService } from './services/template.service';
import { ConfigModule } from '../../config/config.module';

@Module({
  imports: [ConfigModule],
  providers: [EmailService, TemplateService],
  exports: [EmailService],
})
export class EmailModule {}

