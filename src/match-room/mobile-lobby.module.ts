import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { MobileLobbyService } from './mobile-lobby.service';

@Module({
  imports: [DatabaseModule],
  providers: [MobileLobbyService],
  exports: [MobileLobbyService],
})
export class MobileLobbyModule {}
