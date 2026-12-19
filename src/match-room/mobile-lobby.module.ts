import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { MobileLobbyController } from './mobile-lobby.controller';
import { MobileLobbyService } from './mobile-lobby.service';

@Module({
  imports: [DatabaseModule],
  controllers: [MobileLobbyController],
  providers: [MobileLobbyService],
})
export class MobileLobbyModule {}
