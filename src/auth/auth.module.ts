import { Module } from '@nestjs/common';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { RefreshSessionService } from './refresh-session.service';
import { AuthController } from './auth.controller';
import { JwtStrategy } from './strategies/jwt.strategy';
import { JwtRefreshStrategy } from './strategies/jwt-refresh.strategy';
import { TwitchOAuthService } from './oauth/twitch-oauth.service';
import { DiscordOAuthService } from './oauth/discord-oauth.service';
import { EAOAuthService } from './oauth/ea-oauth.service';
import { PSNOAuthService } from './oauth/psn-oauth.service';
import { SteamOAuthService } from './oauth/steam-oauth.service';
import { YoutubeOAuthService } from './oauth/youtube-oauth.service';
import { OAuthStateStore } from './oauth-state.store';
import { OAuthTokenExchangeStore } from './oauth-token-exchange.store';
import { ConfigModule } from '../config/config.module';
import { ConfigService } from '../config/config.service';
import { DatabaseModule } from '../database/database.module';
import { EmailModule } from '../common/email/email.module';

@Module({
  imports: [
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService): JwtModuleOptions => ({
        secret: configService.jwt.secret,
        signOptions: {
          expiresIn: configService.jwt.expiration as any,
        },
      }),
      inject: [ConfigService],
    }),
    ThrottlerModule.forRootAsync({
      imports: [ConfigModule],
      useFactory: (configService: ConfigService) => ({
        throttlers: [
          {
            ttl: configService.throttle.ttl * 1000, // Convert to milliseconds
            limit: configService.throttle.limit,
          },
        ],
      }),
      inject: [ConfigService],
    }),
    ConfigModule,
    DatabaseModule,
  ],
  controllers: [AuthController],
  providers: [
    OAuthStateStore,
    OAuthTokenExchangeStore,
    RefreshSessionService,
    AuthService,
    JwtStrategy,
    JwtRefreshStrategy,
    TwitchOAuthService,
    DiscordOAuthService,
    EAOAuthService,
    PSNOAuthService,
    SteamOAuthService,
    YoutubeOAuthService,
  ],
  exports: [AuthService, TwitchOAuthService, YoutubeOAuthService],
})
export class AuthModule { }

