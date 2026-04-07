import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { ProfileDisplayNameService } from './profile-display-name.service';

@Global()
@Module({
  providers: [PrismaService, ProfileDisplayNameService],
  exports: [PrismaService, ProfileDisplayNameService],
})
export class DatabaseModule {}

