import { Module } from '@nestjs/common';
import { SkillVerificationService } from './skill-verification.service';
import { SkillVerificationController } from './skill-verification.controller';
import { DatabaseModule } from '../database/database.module';
import { FileUploadModule } from '../common/file-upload/file-upload.module';
import { EmailModule } from '../common/email/email.module';
import { GameVersionModule } from '../game-version/game-version.module';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { RankingModule } from '../ranking/ranking.module';

@Module({
  imports: [DatabaseModule, FileUploadModule, EmailModule, GameVersionModule, AuditModule, NotificationsModule, RankingModule],
  controllers: [SkillVerificationController],
  providers: [SkillVerificationService],
  exports: [SkillVerificationService],
})
export class SkillVerificationModule {}

