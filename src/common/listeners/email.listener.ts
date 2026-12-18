import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { EmailService } from '../email/email.service';
import { PrismaService } from '../../database/prisma.service';
import {
  UserCreatedEvent,
  PasswordResetRequestedEvent,
  SkillVerificationReviewedEvent,
  MatchResultSubmittedEvent,
  PromotionRelegationProcessedEvent,
  WithdrawalOtpRequestedEvent,
  MarketplaceListingOtpEvent,
  MarketplaceBuyOtpEvent,
} from '../events';
import { formatEligibilityLabel } from '../../promotion-relegation/season-eligibility-messages';

@Injectable()
export class EmailListener {
  private readonly logger = new Logger(EmailListener.name);

  constructor(
    private readonly emailService: EmailService,
    private readonly prisma: PrismaService,
  ) {}

  @OnEvent('user.created')
  async handleUserCreated(event: UserCreatedEvent) {
    this.logger.log(`Handling user.created event for user ${event.user.id}`);

    if (event.user.email && event.otp) {
      try {
        await this.emailService.sendVerificationEmail(
          event.user.email,
          event.otp,
        );
        this.logger.log(`Verification email sent to ${event.user.email}`);
      } catch (error) {
        this.logger.error(`Failed to send verification email: ${error.message}`);
      }
    }
  }

  @OnEvent('withdrawal.otp.requested')
  async handleWithdrawalOtpRequested(event: WithdrawalOtpRequestedEvent) {
    this.logger.log(`Handling withdrawal.otp.requested for ${event.email}`);
    try {
      await this.emailService.sendWithdrawalConfirmationEmail(event.email, event.otp);
      this.logger.log(`Withdrawal confirmation email sent to ${event.email}`);
    } catch (error) {
      this.logger.error(`Failed to send withdrawal confirmation email: ${error.message}`);
    }
  }

  @OnEvent('marketplace.listing.otp')
  async handleMarketplaceListingOtp(event: MarketplaceListingOtpEvent) {
    this.logger.log(`Handling marketplace.listing.otp for ${event.email}`);
    try {
      await this.emailService.sendMarketplaceListingOtpEmail(
        event.email,
        event.otpCode,
        event.cardLabel,
        event.priceCoins,
      );
      this.logger.log(`Marketplace listing OTP email sent to ${event.email}`);
    } catch (error) {
      this.logger.error(`Failed to send marketplace listing OTP email: ${error.message}`);
    }
  }

  @OnEvent('marketplace.buy.otp')
  async handleMarketplaceBuyOtp(event: MarketplaceBuyOtpEvent) {
    this.logger.log(`Handling marketplace.buy.otp for ${event.email}`);
    try {
      await this.emailService.sendMarketplaceBuyOtpEmail(
        event.email,
        event.otpCode,
        event.cardLabel,
        event.priceCoins,
      );
      this.logger.log(`Marketplace buy OTP email sent to ${event.email}`);
    } catch (error) {
      this.logger.error(`Failed to send marketplace buy OTP email: ${error.message}`);
    }
  }

  @OnEvent('password.reset.requested')
  async handlePasswordResetRequested(event: PasswordResetRequestedEvent) {
    this.logger.log(`Handling password.reset.requested event for user ${event.userId}`);
    
    try {
      await this.emailService.sendPasswordResetEmail(
        event.email,
        event.resetToken,
      );
      this.logger.log(`Password reset email sent to ${event.email}`);
    } catch (error) {
      this.logger.error(`Failed to send password reset email: ${error.message}`);
    }
  }

  @OnEvent('skill.verification.reviewed')
  async handleSkillVerificationReviewed(event: SkillVerificationReviewedEvent) {
    this.logger.log(`Handling skill.verification.reviewed event for verification ${event.verificationId}`);
    
    try {
      await this.emailService.sendSkillVerificationNotification(
        event.email,
        event.status,
        event.adminNotes || undefined,
      );
      this.logger.log(`Skill verification notification sent to ${event.email}`);
    } catch (error) {
      this.logger.error(`Failed to send skill verification notification: ${error.message}`);
    }
  }

  @OnEvent('match.result.submitted')
  async handleMatchResultSubmitted(event: MatchResultSubmittedEvent) {
    this.logger.log(`Handling match.result.submitted event for match ${event.matchId}`);
    
    // Get opponent details and send notification
    // Note: This requires database access, so we'll need to inject PrismaService
    // For now, we'll handle this in the matches service listener
  }

  @OnEvent('promotion.relegation.processed')
  async handlePromotionRelegationProcessed(event: PromotionRelegationProcessedEvent) {
    this.logger.log(`Handling promotion.relegation.processed event for user ${event.userId}`);
    
    if (event.email) {
      try {
        const nextSeasonPlacement = event.nextPlacementLabel ?? (event.eligibility
          ? formatEligibilityLabel(event.eligibility.skillTier, event.eligibility.allowedTierTypes)
          : undefined);
        await this.emailService.sendPromotionRelegationNotification(
          event.email,
          event.type,
          event.currentPlacementLabel ?? event.leagueName,
          nextSeasonPlacement,
          event.eligibility?.forSeasonName,
        );
        this.logger.log(`${event.type} notification sent to ${event.email}`);
      } catch (error) {
        this.logger.error(`Failed to send ${event.type} notification: ${error.message}`);
      }
    }
  }
}

