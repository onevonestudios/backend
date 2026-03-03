import { Module } from '@nestjs/common';
import { ChampionsLeagueService } from './champions-league.service';
import { ChampionsLeagueController } from './champions-league.controller';
import { ChampionsLeagueParticipantController } from './champions-league-participant.controller';
import { ChampionsLeagueLifecycleService } from './champions-league-lifecycle.service';
import { ChampionsLeagueReminderService } from './champions-league-reminder.service';
import { DatabaseModule } from '../database/database.module';
import { GameVersionModule } from '../game-version/game-version.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { EmailModule } from '../common/email/email.module';

@Module({
  imports: [DatabaseModule, GameVersionModule, NotificationsModule, EmailModule],
  controllers: [ChampionsLeagueParticipantController, ChampionsLeagueController],
  providers: [ChampionsLeagueService, ChampionsLeagueLifecycleService, ChampionsLeagueReminderService],
  exports: [ChampionsLeagueService],
})
export class ChampionsLeagueModule {}
