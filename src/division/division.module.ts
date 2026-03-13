import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { DivisionController } from './division.controller';
import { DivisionService } from './division.service';

@Module({
  imports: [DatabaseModule],
  controllers: [DivisionController],
  providers: [DivisionService],
  exports: [DivisionService],
})
export class DivisionModule {}
