import { Module, forwardRef } from '@nestjs/common';
import { MatchesService } from './matches.service';
import { MatchesController } from './matches.controller';
import { MatchLifecycleService } from './match-lifecycle.service';
import { MatchReminderService } from './match-reminder.service';
import { MatchAvailabilityService } from './match-availability.service';
import { DatabaseModule } from '../database/database.module';
import { FileUploadModule } from '../common/file-upload/file-upload.module';
import { EmailModule } from '../common/email/email.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ScoreScannerModule } from '../score-scanner/score-scanner.module';
import { StatisticsModule } from '../statistics/statistics.module';
import { MatchRoomModule } from '../match-room/match-room.module';
import { MatchRoomChatModule } from '../match-room-chat/match-room-chat.module';
import { RiskScoringModule } from '../risk-scoring/risk-scoring.module';

@Module({
  imports: [
    DatabaseModule,
    ScoreScannerModule,
    FileUploadModule,
    EmailModule,
    AuditModule,
    NotificationsModule,
    StatisticsModule,
    RiskScoringModule,
    forwardRef(() => MatchRoomModule),
    MatchRoomChatModule,
  ],
  controllers: [MatchesController],
  providers: [
    MatchesService,
    MatchLifecycleService,
    MatchReminderService,
    MatchAvailabilityService,
  ],
  exports: [MatchesService, MatchAvailabilityService],
})
export class MatchesModule {}

