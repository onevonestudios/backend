import { Module } from '@nestjs/common';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { AccountDeletionService } from './account-deletion.service';
import { DatabaseModule } from '../database/database.module';
import { AuditModule } from '../audit/audit.module';
import { EmailModule } from '../common/email/email.module';
import { GameVersionModule } from '../game-version/game-version.module';
import { AuthModule } from '../auth/auth.module';
import { RankingModule } from '../ranking/ranking.module';

@Module({
  imports: [DatabaseModule, AuditModule, EmailModule, GameVersionModule, AuthModule, RankingModule],
  controllers: [UsersController],
  providers: [UsersService, AccountDeletionService],
  exports: [UsersService],
})
export class UsersModule {}

