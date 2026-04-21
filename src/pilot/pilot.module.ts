import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { EmailModule } from '../common/email/email.module';
import { PilotApplicationsController } from './pilot-applications.controller';
import { PilotApplicationsService } from './pilot-applications.service';

@Module({
  imports: [DatabaseModule, EmailModule],
  controllers: [PilotApplicationsController],
  providers: [PilotApplicationsService],
})
export class PilotModule {}
