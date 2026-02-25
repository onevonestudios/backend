import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { FileUploadService } from '../common/file-upload/file-upload.service';
import { GameVersionService } from '../game-version/game-version.service';
import { SubmitVerificationDto } from './dto/submit-verification.dto';
import { ReviewVerificationDto } from './dto/review-verification.dto';
import { VerificationStatus, SkillTier } from '@prisma/client';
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

    if (!file) {
      throw new BadRequestException('Screenshot is required');
    }

    // Upload screenshot
    const screenshotUrl = await this.fileUploadService.uploadImage(file);

    // Check if user has pending verification
    const pendingVerification = await this.prisma.skillVerification.findFirst({
      where: {
        userId,
        gameVersion,
        status: VerificationStatus.PENDING,
      },
    });

    if (pendingVerification) {
      throw new BadRequestException('You already have a pending verification for this game version');
    }

    // Create verification
    const verification = await this.prisma.skillVerification.create({
      data: {
        userId,
        gameVersion,
        screenshotUrl,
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

  async reviewVerification(
    verificationId: string,
    reviewerId: string,
    reviewVerificationDto: ReviewVerificationDto,
  ) {
    const { status, skillTier, adminNotes } = reviewVerificationDto;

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
    const verification = await this.prisma.skillVerification.findFirst({
      where: {
        userId,
        status: VerificationStatus.APPROVED,
      },
      orderBy: { createdAt: 'desc' },
    });
    return verification?.skillTier ?? null;
  }
}

