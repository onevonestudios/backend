import { Module } from '@nestjs/common';
import { VasService } from './vas.service';
import { VasController } from './vas.controller';
import { DatabaseModule } from '../database/database.module';
import { ConfigModule } from '../config/config.module';

@Module({
  imports: [DatabaseModule, ConfigModule],
  controllers: [VasController],
  providers: [VasService],
  exports: [VasService],
})
export class VasModule {}
