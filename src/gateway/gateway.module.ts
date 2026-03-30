import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MatchGateway } from './match.gateway';
import { WsAuthGuard } from './ws-auth.guard';
import { ConfigModule } from '../config/config.module';
import { ConfigService } from '../config/config.service';
import { DatabaseModule } from '../database/database.module';

@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        secret: configService.jwt.secret,
        signOptions: { expiresIn: configService.jwt.expiration as unknown as number },
      }),
      inject: [ConfigService],
    }),
    ConfigModule,
    DatabaseModule,
  ],
  providers: [MatchGateway, WsAuthGuard],
  exports: [MatchGateway],
})
export class GatewayModule {}
