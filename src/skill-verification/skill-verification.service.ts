import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { FileUploadService } from '../common/file-upload/file-upload.service';
import { GameVersionService } from '../game-version/game-version.service';
import { AuditService } from '../audit/audit.service';
import { RankingService } from '../ranking/ranking.service';
import { SubmitVerificationDto } from './dto/submit-verification.dto';
import { ReviewVerificationDto } from './dto/review-verification.dto';
import { VerificationStatus, SkillTier, AuditAction, NotificationType, SkillVerificationSource } from '@prisma/client';
import { NotificationsService } from '../notifications/notifications.service';
import {
  SkillVerificationSubmittedEvent,
  SkillVerificationReviewedEvent,
} from '../common/events';

@Injectable()
export class SkillVerificationService {
  constructor(
    private prisma: PrismaService,
    private fileUploadService: FileUploadService,
    private gameVersionService: GameVersionService,
    private eventEmitter: EventEmitter2,
    private auditService: AuditService,
    private notificationsService: NotificationsService,
    private rankingService: RankingService,
  ) {}

  async submitVerification(
    userId: string,
    submitVerificationDto: SubmitVerificationDto,
    file: Express.Multer.File,
  ) {
    const { gameVersion } = submitVerificationDto;

    const isActive = await this.gameVersionService.isActiveCode(gameVersion);
    if (!isActive) {
      throw new BadRequestException(`Game version "${gameVersion}" is not active or does not exist`);
    }

    const existingLifetimeRequest = await this.prisma.skillVerification.findFirst({
      where: {
        userId,
        source: SkillVerificationSource.USER_SUBMISSION,
      },
      select: { id: true },
    });

    if (existingLifetimeRequest) {
      throw new BadRequestException('You can only submit a skill verification request once');
    }

    if (!file) {
      throw new BadRequestException('Screenshot is required');
    }

    // Upload screenshot
    const screenshotUrl = await this.fileUploadService.uploadImage(file);

    // Create verification
    const verification = await this.prisma.skillVerification.create({
      data: {
        userId,
        gameVersion,
        screenshotUrl,
        source: SkillVerificationSource.USER_SUBMISSION,
        status: VerificationStatus.PENDING,
      },
      include: {
        user: {
          include: {
            profile: true,
          },
        },
      },
    });

    // Emit skill verification submitted event
    this.eventEmitter.emit(
      'skill.verification.submitted',
      new SkillVerificationSubmittedEvent(verification.id, userId, gameVersion),
    );

    return verification;
  }

  async getMyVerifications(userId: string) {
    const verifications = await this.prisma.skillVerification.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });

    return verifications;
  }

  async getVerificationById(verificationId: string) {
    const verification = await this.prisma.skillVerification.findUnique({
      where: { id: verificationId },
      include: {
        user: {
          include: {
            profile: true,
            gamingPlatformLinks: true,
          },
        },
        reviewer: {
          include: {
            profile: true,
          },
        },
      },
    });

    if (!verification) {
      throw new NotFoundException('Verification not found');
    }

    return verification;
  }

  async getPendingVerifications() {
    const verifications = await this.prisma.skillVerification.findMany({
      where: { status: VerificationStatus.PENDING },
      include: {
        user: {
          include: {
            profile: true,
            gamingPlatformLinks: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    return verifications;
  }

  /**
   * Verifications this admin approved or rejected today (server local calendar day).
   */
  async countProcessedTodayByReviewer(reviewerId: string): Promise<number> {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date();
    end.setHours(23, 59, 59, 999);

    return this.prisma.skillVerification.count({
      where: {
        reviewedBy: reviewerId,
        reviewedAt: { gte: start, lte: end },
        status: { in: [VerificationStatus.APPROVED, VerificationStatus.REJECTED] },
      },
    });
  }

  async reviewVerification(
    verificationId: string,
    reviewerId: string,
    reviewVerificationDto: ReviewVerificationDto,
  ) {
    const { status, skillTier, rankPoints, adminNotes } = reviewVerificationDto;

    const verification = await this.prisma.skillVerification.findUnique({
      where: { id: verificationId },
      include: {
        user: true,
      },
    });

    if (!verification) {
      throw new NotFoundException('Verification not found');
    }

    if (verification.status !== VerificationStatus.PENDING) {
      throw new BadRequestException('Verification has already been reviewed');
    }

    if (status === VerificationStatus.APPROVED && !skillTier) {
      throw new BadRequestException('Skill tier is required when approving verification');
    }

    const updatedVerification = await this.prisma.skillVerification.update({
      where: { id: verificationId },
      data: {
        status,
        skillTier: status === VerificationStatus.APPROVED ? skillTier : null,
        adminNotes,
        reviewedBy: reviewerId,
        reviewedAt: new Date(),
      },
      include: {
        user: {
          include: {
            profile: true,
          },
        },
      },
    });

    if (status === VerificationStatus.APPROVED && skillTier) {
      await this.rankingService.setUserRankPoints(verification.userId, {
        skillTier,
        rankPoints,
      });
    }

    await this.auditService.log({
      actorId: reviewerId,
      action: status === VerificationStatus.APPROVED ? AuditAction.SKILL_VERIFICATION_APPROVED : AuditAction.SKILL_VERIFICATION_REJECTED,
      entityType: 'SkillVerification',
      entityId: verificationId,
      details: {
        userId: verification.userId,
        gameVersion: verification.gameVersion,
        ...(status === VerificationStatus.APPROVED && skillTier != null && { skillTier }),
        ...(adminNotes != null && adminNotes !== '' && { adminNotes }),
      },
    });

    await this.notificationsService.create({
      userId: verification.userId,
      type: status === VerificationStatus.APPROVED ? NotificationType.SKILL_VERIFICATION_APPROVED : NotificationType.SKILL_VERIFICATION_REJECTED,
      title: status === VerificationStatus.APPROVED ? 'Skill verification approved' : 'Skill verification rejected',
      body:
        status === VerificationStatus.APPROVED
          ? (skillTier != null ? `Your ${verification.gameVersion} verification was approved. Tier assigned: ${skillTier}.` : 'Your skill verification was approved.')
          : (adminNotes?.trim() ? `Your ${verification.gameVersion} verification was rejected. ${adminNotes.trim()}` : `Your ${verification.gameVersion} verification was rejected.`),
      linkUrl: '/profile/verify',
    });

    // Emit skill verification reviewed event
    if (verification.user && verification.user.email) {
      this.eventEmitter.emit(
        'skill.verification.reviewed',
        new SkillVerificationReviewedEvent(
          verificationId,
          verification.userId,
          verification.user.email,
          status.toLowerCase() as 'approved' | 'rejected',
          adminNotes ?? null,
        ),
      );
    }

    return updatedVerification;
  }

  /**
   * Returns the user's skill tier for league eligibility. Not tied to game version.
   * Uses the same query as UsersService.getProfile so the tier matches what the profile shows.
   */
  async getUserSkillTier(userId: string, _gameVersion?: string) {
    return this.rankingService.getUserSkillTier(userId);
  }
}

