import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { MatchGateway } from '../gateway/match.gateway';
import { FileUploadService } from '../common/file-upload/file-upload.service';
import { MatchRoomStatus, ProofValidationStatus } from '@prisma/client';

const CHALLENGE_PROBABILITY_BASE = 0.10;
const CHALLENGE_PROBABILITY_ELITE = 0.15;
const CHALLENGE_PROBABILITY_FIRST_TIME = 0.12;
const CHALLENGE_PROBABILITY_FLAGGED = 0.15;
const CHALLENGE_RESPONSE_WINDOW_MS = 60 * 1000;

@Injectable()
export class ProofChallengeService {
  private readonly logger = new Logger(ProofChallengeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: MatchGateway,
    private readonly fileUploadService: FileUploadService,
  ) {}

  async shouldTriggerChallenge(matchRoomId: string): Promise<boolean> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      include: {
        match: {
          include: {
            player1: { select: { id: true, skillTier: true } },
            player2: { select: { id: true, skillTier: true } },
          },
        },
        streams: { where: { isLiveVerified: true } },
      },
    });

    if (!room || room.status !== MatchRoomStatus.ACTIVE) return false;

    if (room.streams.length > 0) return false;

    let probability = CHALLENGE_PROBABILITY_BASE;

    const isElite =
      room.match.player1.skillTier === 'ELITE' ||
      room.match.player2.skillTier === 'ELITE';
    if (isElite) probability = CHALLENGE_PROBABILITY_ELITE;

    const previousMatches = await this.prisma.match.count({
      where: {
        OR: [
          { player1Id: room.match.player1Id, player2Id: room.match.player2Id },
          { player1Id: room.match.player2Id, player2Id: room.match.player1Id },
        ],
      },
    });
    if (previousMatches <= 1) {
      probability = Math.max(probability, CHALLENGE_PROBABILITY_FIRST_TIME);
    }

    for (const player of [room.match.player1, room.match.player2]) {
      const flagCount = await this.prisma.matchReview.count({
        where: {
          matchRoom: {
            match: {
              OR: [{ player1Id: player.id }, { player2Id: player.id }],
            },
          },
          decision: { in: ['REJECTED', 'ESCALATED'] },
        },
      });
      if (flagCount > 0) {
        probability = Math.max(probability, CHALLENGE_PROBABILITY_FLAGGED);
        break;
      }
    }

    return Math.random() < probability;
  }

  async triggerChallenge(matchRoomId: string): Promise<string | null> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      include: {
        match: { select: { player1Id: true, player2Id: true } },
      },
    });

    if (!room || !room.matchStartedAt) return null;

    const players = [room.match.player1Id, room.match.player2Id];
    const targetPlayer = players[Math.floor(Math.random() * players.length)];

    const deadline = new Date(Date.now() + CHALLENGE_RESPONSE_WINDOW_MS);

    const challenge = await this.prisma.proofChallenge.create({
      data: {
        matchRoomId,
        playerId: targetPlayer,
        deadline,
      },
    });

    this.gateway.emitToUser(targetPlayer, 'challenge:issued', {
      challengeId: challenge.id,
      deadline: deadline.toISOString(),
      message: 'Upload a screenshot showing your current game state',
    });

    this.gateway.emitToRoom(room.roomCode, 'challenge:active', {
      challengeId: challenge.id,
      targetPlayerId: targetPlayer,
    });

    this.logger.log(
      `Challenge ${challenge.id} issued to player ${targetPlayer} in room ${matchRoomId}`,
    );

    setTimeout(() => {
      this.handleChallengeTimeout(challenge.id);
    }, CHALLENGE_RESPONSE_WINDOW_MS + 5000);

    return challenge.id;
  }

  async respondToChallenge(
    challengeId: string,
    playerId: string,
    file: Express.Multer.File,
  ) {
    const challenge = await this.prisma.proofChallenge.findUnique({
      where: { id: challengeId },
      include: { matchRoom: { select: { roomCode: true } } },
    });

    if (!challenge) throw new Error('Challenge not found');
    if (challenge.playerId !== playerId) throw new Error('Not your challenge');
    if (challenge.respondedAt) throw new Error('Already responded');

    const now = new Date();
    const isExpired = now > challenge.deadline;

    const fileUrl = await this.fileUploadService.uploadImage(file);

    await this.prisma.proofChallenge.update({
      where: { id: challengeId },
      data: {
        respondedAt: now,
        proofUrl: fileUrl,
        isValid: !isExpired,
      },
    });

    this.gateway.emitToRoom(challenge.matchRoom.roomCode, 'challenge:responded', {
      challengeId,
      playerId,
      isValid: !isExpired,
    });

    return { isValid: !isExpired, isExpired };
  }

  private async handleChallengeTimeout(challengeId: string) {
    const challenge = await this.prisma.proofChallenge.findUnique({
      where: { id: challengeId },
      include: { matchRoom: { select: { roomCode: true, id: true } } },
    });

    if (!challenge || challenge.respondedAt) return;

    await this.prisma.proofChallenge.update({
      where: { id: challengeId },
      data: { isValid: false },
    });

    this.gateway.emitToRoom(challenge.matchRoom.roomCode, 'challenge:expired', {
      challengeId,
      playerId: challenge.playerId,
    });

    this.logger.warn(
      `Challenge ${challengeId} expired without response from player ${challenge.playerId}`,
    );
  }
}
