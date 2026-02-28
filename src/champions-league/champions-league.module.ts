import { Module } from '@nestjs/common';
import { ChampionsLeagueService } from './champions-league.service';
import { ChampionsLeagueController } from './champions-league.controller';
import { ChampionsLeagueParticipantController } from './champions-league-participant.controller';
import { DatabaseModule } from '../database/database.module';
import { GameVersionModule } from '../game-version/game-version.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [DatabaseModule, GameVersionModule, NotificationsModule],
  controllers: [ChampionsLeagueParticipantController, ChampionsLeagueController],
  providers: [ChampionsLeagueService],
  exports: [ChampionsLeagueService],
})
export class ChampionsLeagueModule {}
