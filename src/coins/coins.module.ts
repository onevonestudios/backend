import { Global, Module } from '@nestjs/common';
import { CoinService } from './coin.service';
import { ConfigModule } from '../config/config.module';
import { DatabaseModule } from '../database/database.module';

@Global()
@Module({
  imports: [ConfigModule, DatabaseModule],
  providers: [CoinService],
  exports: [CoinService],
})
export class CoinsModule {}
