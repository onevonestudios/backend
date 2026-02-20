import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { MatchesService } from './matches.service';
import { MatchesController } from './matches.controller';
import { MatchLifecycleService } from './match-lifecycle.service';
import { DatabaseModule } from '../database/database.module';
import { FileUploadModule } from '../common/file-upload/file-upload.module';
import { EmailModule } from '../common/email/email.module';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    DatabaseModule,
    FileUploadModule,
    EmailModule,
  ],
  controllers: [MatchesController],
  providers: [MatchesService, MatchLifecycleService],
  exports: [MatchesService],
})
export class MatchesModule {}

