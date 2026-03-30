import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { createHash } from 'crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../database/prisma.service';
import { FileUploadService } from '../common/file-upload/file-upload.service';
import { ProofType, ProofValidationStatus, MatchRoomStatus, ReviewDecision } from '@prisma/client';
import { MatchProofSubmittedEvent } from '../common/events';

const MIN_MATCH_DURATION_MS = 3 * 60 * 1000;
const MAX_MATCH_DURATION_MS = 60 * 60 * 1000;
const PROOF_GRACE_MINUTES = 20;
const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;

const ALLOWED_SCREENSHOT_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
const ALLOWED_VIDEO_MIMES = [
  'video/mp4',
  'video/quicktime',
  'video/x-msvideo',
  'video/webm',
];

@Injectable()
export class MatchProofService {
  private readonly logger = new Logger(MatchProofService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fileUploadService: FileUploadService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async submitProof(
    matchRoomId: string,
    userId: string,
    proofType: ProofType,
    file: Express.Multer.File,
  ) {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      include: {
        match: { select: { player1Id: true, player2Id: true } },
        review: {
          select: { decision: true, additionalProofDeadline: true },
        },
      },
    });

    if (!room) throw new NotFoundException('Match room not found');

    const { match, review: matchReview } = room;
    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not a participant in this match');
    }

    if (!room.matchEndedAt) {
      throw new BadRequestException('Match has not ended yet');
    }

    const isInfoRequested =
      matchReview?.decision === ReviewDecision.INFO_REQUESTED;
    const additionalDeadline = matchReview?.additionalProofDeadline;

    let isLate = false;
    if (isInfoRequested && additionalDeadline) {
      if (new Date() > additionalDeadline) {
        throw new BadRequestException(
          'The additional proof deadline has passed.',
        );
      }
    } else if (room.proofDeadline) {
      const now = new Date();
      const graceDeadline = new Date(
        room.proofDeadline.getTime() + PROOF_GRACE_MINUTES * 60 * 1000,
      );

      if (now > graceDeadline) {
        throw new BadRequestException(
          'Proof grace period has passed. Please use the standard result submission instead.',
        );
      }

      if (now > room.proofDeadline) {
        isLate = true;
      }
    }

    if (!isInfoRequested) {
      const existingProof = await this.prisma.matchProof.findFirst({
        where: { matchRoomId, playerId: userId },
      });
      if (existingProof) {
        throw new BadRequestException('You have already submitted proof for this match');
      }
    }

    this.validateFile(file, proofType);

    const fileHash = createHash('sha256').update(file.buffer).digest('hex');

    let fileUrl: string;
    if (proofType === ProofType.SCREENSHOT) {
      fileUrl = await this.fileUploadService.uploadImage(file);
    } else {
      fileUrl = await this.uploadVideoToS3(file);
    }

    const proof = await this.prisma.matchProof.create({
      data: {
        matchRoomId,
        playerId: userId,
        proofType,
        fileUrl,
        fileHash,
        fileSizeBytes: file.size,
        isLate,
        metadata: {
          originalName: file.originalname,
          mimeType: file.mimetype,
          uploadedAt: new Date().toISOString(),
        },
      },
    });

    this.eventEmitter.emit(
      'match.proof.submitted',
      new MatchProofSubmittedEvent(matchRoomId, userId, proofType),
    );

    const validationErrors = await this.runBasicValidation(proof.id, room);

    return {
      proofId: proof.id,
      fileUrl,
      validationStatus: validationErrors.length === 0 ? 'VALID' : 'INVALID',
      validationErrors,
    };
  }

  private validateFile(file: Express.Multer.File, proofType: ProofType) {
    if (proofType === ProofType.SCREENSHOT) {
      if (!ALLOWED_SCREENSHOT_MIMES.includes(file.mimetype)) {
        throw new BadRequestException(
          `Invalid file type for screenshot. Allowed: ${ALLOWED_SCREENSHOT_MIMES.join(', ')}`,
        );
      }
      if (file.size > MAX_SCREENSHOT_BYTES) {
        throw new BadRequestException('Screenshot must be under 5MB');
      }
    } else if (proofType === ProofType.VIDEO) {
      if (!ALLOWED_VIDEO_MIMES.includes(file.mimetype)) {
        throw new BadRequestException(
          `Invalid file type for video. Allowed: ${ALLOWED_VIDEO_MIMES.join(', ')}`,
        );
      }
      if (file.size > MAX_VIDEO_BYTES) {
        throw new BadRequestException('Video must be under 500MB');
      }
    }
  }

  private async uploadVideoToS3(file: Express.Multer.File): Promise<string> {
    const { S3Client, PutObjectCommand } = await import('@aws-sdk/client-s3');
    const { v4: uuidv4 } = await import('uuid');

    const aws = (this.fileUploadService as unknown as { configService: { aws: { accessKeyId: string; secretAccessKey: string; region: string; s3Bucket: string; s3PublicBaseUrl: string } } }).configService?.aws;

    if (!aws?.accessKeyId || !aws?.secretAccessKey || !aws?.region) {
      throw new BadRequestException('S3 not configured for video uploads');
    }

    const ext = file.originalname.split('.').pop() || 'mp4';
    const date = new Date().toISOString().slice(0, 10);
    const prefix = process.env.NODE_ENV === 'production' ? 'prod' : 'dev';
    const key = `${prefix}/match-proofs/${date}/${uuidv4()}.${ext}`;

    const client = new S3Client({
      region: aws.region,
      credentials: {
        accessKeyId: aws.accessKeyId,
        secretAccessKey: aws.secretAccessKey,
      },
    });

    await client.send(
      new PutObjectCommand({
        Bucket: aws.s3Bucket || 'onevonestudios',
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
      }),
    );

    if (aws.s3PublicBaseUrl) {
      return `${aws.s3PublicBaseUrl.replace(/\/$/, '')}/${key}`;
    }
    return `/${key}`;
  }

  private async runBasicValidation(
    proofId: string,
    room: { matchStartedAt: Date | null; matchEndedAt: Date | null },
  ): Promise<string[]> {
    const errors: string[] = [];

    if (room.matchStartedAt && room.matchEndedAt) {
      const durationMs = room.matchEndedAt.getTime() - room.matchStartedAt.getTime();
      if (durationMs < MIN_MATCH_DURATION_MS) {
        errors.push('MATCH_DURATION_TOO_SHORT');
      }
      if (durationMs > MAX_MATCH_DURATION_MS) {
        errors.push('MATCH_DURATION_TOO_LONG');
      }
    }

    const status = errors.length === 0
      ? ProofValidationStatus.VALID
      : ProofValidationStatus.INVALID;

    await this.prisma.matchProof.update({
      where: { id: proofId },
      data: {
        validationStatus: status,
        validationErrors: errors,
        validatedAt: new Date(),
      },
    });

    return errors;
  }

  async getProofsForRoom(matchRoomId: string) {
    return this.prisma.matchProof.findMany({
      where: { matchRoomId },
      include: {
        player: {
          select: {
            id: true,
            profile: { select: { displayName: true } },
          },
        },
      },
      orderBy: { submittedAt: 'asc' },
    });
  }
}
