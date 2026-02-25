import { Module } from '@nestjs/common';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { DatabaseModule } from '../database/database.module';
import { AuditModule } from '../audit/audit.module';
import { EmailModule } from '../common/email/email.module';
import { GameVersionModule } from '../game-version/game-version.module';

@Module({
  imports: [DatabaseModule, AuditModule, EmailModule, GameVersionModule],
  controllers: [UsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}

