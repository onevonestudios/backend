import { Module } from '@nestjs/common';
import { MatchesService } from './matches.service';
import { MatchesController } from './matches.controller';
import { MatchLifecycleService } from './match-lifecycle.service';
import { MatchReminderService } from './match-reminder.service';
import { DatabaseModule } from '../database/database.module';
import { FileUploadModule } from '../common/file-upload/file-upload.module';
import { EmailModule } from '../common/email/email.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [
    DatabaseModule,
    FileUploadModule,
    EmailModule,
    AuditModule,
    NotificationsModule,
  ],
  controllers: [MatchesController],
  providers: [MatchesService, MatchLifecycleService, MatchReminderService],
  exports: [MatchesService],
})
export class MatchesModule {}

