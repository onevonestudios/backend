import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard } from '@nestjs/throttler';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ConfigModule } from './config/config.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { SkillVerificationModule } from './skill-verification/skill-verification.module';
import { LeaguesModule } from './leagues/leagues.module';
import { SeasonsModule } from './seasons/seasons.module';
import { MatchesModule } from './matches/matches.module';
import { StatisticsModule } from './statistics/statistics.module';
import { PromotionRelegationModule } from './promotion-relegation/promotion-relegation.module';
import { PaymentModule } from './payment/payment.module';
import { AnnouncementsModule } from './announcements/announcements.module';
import { NotificationsModule } from './notifications/notifications.module';
import { AuditModule } from './audit/audit.module';
import { GameVersionModule } from './game-version/game-version.module';
import { DivisionModule } from './division/division.module';
import { ChampionsLeagueModule } from './champions-league/champions-league.module';
import { SupportModule } from './support/support.module';
import { RankingModule } from './ranking/ranking.module';
import { FollowsModule } from './follows/follows.module';
import { FeedModule } from './feed/feed.module';
import { AchievementsModule } from './achievements/achievements.module';
import { FileUploadModule } from './common/file-upload/file-upload.module';
import { EmailModule } from './common/email/email.module';
import { ListenersModule } from './common/listeners/listeners.module';
import { PromotionalCardsModule } from './promotional-cards/promotional-cards.module';
import { GatewayModule } from './gateway/gateway.module';
import { MatchRoomModule } from './match-room/match-room.module';
import { MatchRoomChatModule } from './match-room-chat/match-room-chat.module';
import { MatchProofModule } from './match-proof/match-proof.module';
import { MatchReviewModule } from './match-review/match-review.module';
import { StreamCheckModule } from './stream-check/stream-check.module';
import { RiskScoringModule } from './risk-scoring/risk-scoring.module';
import { ReputationModule } from './reputation/reputation.module';
import { AdminModule } from './admin/admin.module';
import { PilotModule } from './pilot/pilot.module';
import { ContactModule } from './contact/contact.module';
import { CoinsModule } from './coins/coins.module';
import { VasModule } from './vas/vas.module';
import { TriviaModule } from './trivia/trivia.module';
import { FcMobileModule } from './fc-mobile/fc-mobile.module';
import { MobilePracticeModule } from './mobile-practice/mobile-practice.module';
import { MatchdayMetricsModule } from './matchday-metrics/matchday-metrics.module';
import { AppController } from './app.controller';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { SentryModule } from '@sentry/nestjs/setup';
import { APP_FILTER } from '@nestjs/core';
import { SentryGlobalFilter } from '@sentry/nestjs/setup';

@Module({
  imports: [
    SentryModule.forRoot(),
    ConfigModule,
    AnalyticsModule,
    DatabaseModule,
    CoinsModule,
    VasModule,
    TriviaModule,
    FcMobileModule,
    MobilePracticeModule,
    MatchdayMetricsModule,
    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),
    ListenersModule,
    AuthModule,
    UsersModule,
    SkillVerificationModule,
    LeaguesModule,
    SeasonsModule,
    MatchesModule,
    StatisticsModule,
    PromotionRelegationModule,
    PaymentModule,
    AnnouncementsModule,
    NotificationsModule,
    AuditModule,
    GameVersionModule,
    DivisionModule,
    ChampionsLeagueModule,
    SupportModule,
    RankingModule,
    FollowsModule,
    FeedModule,
    AchievementsModule,
    PromotionalCardsModule,
    GatewayModule,
    MatchRoomModule,
    MatchRoomChatModule,
    MatchProofModule,
    MatchReviewModule,
    StreamCheckModule,
    RiskScoringModule,
    ReputationModule,
    AdminModule,
    PilotModule,
    ContactModule,
    FileUploadModule,
    EmailModule,
  ],
  controllers: [AppController],
  providers: [
    {
      provide: APP_FILTER,
      useClass: SentryGlobalFilter,
    },
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
