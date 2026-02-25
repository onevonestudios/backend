import { Module } from '@nestjs/common';
import { GameVersionService } from './game-version.service';
import { GameVersionController } from './game-version.controller';
import { DatabaseModule } from '../database/database.module';

@Module({
  imports: [DatabaseModule],
  controllers: [GameVersionController],
  providers: [GameVersionService],
  exports: [GameVersionService],
})
export class GameVersionModule {}
