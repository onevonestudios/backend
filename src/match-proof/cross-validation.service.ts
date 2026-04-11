import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { ProofType } from '@prisma/client';

interface CrossValidationResult {
  isAligned: boolean;
  issues: string[];
}

@Injectable()
export class CrossValidationService {
  private readonly logger = new Logger(CrossValidationService.name);

  constructor(private readonly prisma: PrismaService) {}

  async validateCrossPlayer(
    matchRoomId: string,
    options?: { ignoreOcrScoreMismatch?: boolean },
  ): Promise<CrossValidationResult> {
    const proofs = await this.prisma.matchProof.findMany({
      where: { matchRoomId },
      include: {
        player: {
          select: { id: true, profile: { select: { displayName: true } } },
        },
      },
    });

    const issues: string[] = [];

    if (proofs.length < 2) {
      issues.push('Both players must submit proof for cross-validation');
      return { isAligned: false, issues };
    }

    const [proof1, proof2] = proofs;

    const timeDiffMs = Math.abs(
      proof1.submittedAt.getTime() - proof2.submittedAt.getTime(),
    );
    if (timeDiffMs > 15 * 60 * 1000) {
      issues.push(
        `Proof submission times differ by ${Math.round(timeDiffMs / 60000)} minutes`,
      );
    }

    if (
      proof1.proofType === ProofType.SCREENSHOT &&
      proof2.proofType === ProofType.SCREENSHOT &&
      proof1.metadata &&
      proof2.metadata
    ) {
      const m1 = proof1.metadata as Record<string, unknown>;
      const m2 = proof2.metadata as Record<string, unknown>;

      if (m1.ocrScore && m2.ocrScore && m1.ocrScore !== m2.ocrScore) {
        issues.push(
          `OCR scores don't match: ${String(m1.ocrScore)} vs ${String(m2.ocrScore)}`,
        );
      }
    }

    if (
      proof1.fileHash &&
      proof2.fileHash &&
      proof1.fileHash === proof2.fileHash
    ) {
      issues.push('Both players submitted identical files');
    }

    const filtered =
      options?.ignoreOcrScoreMismatch === true
        ? issues.filter((i) => !i.includes("OCR scores don't match"))
        : issues;

    return {
      isAligned: filtered.length === 0,
      issues: filtered,
    };
  }

  async validateScoreAlignment(
    matchRoomId: string,
    submittedPlayer1Score: number,
    submittedPlayer2Score: number,
    options?: { skipOcr?: boolean },
  ): Promise<{ isAligned: boolean; issues: string[] }> {
    if (options?.skipOcr === true) {
      return { isAligned: true, issues: [] };
    }

    const proofs = await this.prisma.matchProof.findMany({
      where: { matchRoomId, proofType: ProofType.SCREENSHOT },
      select: { metadata: true, playerId: true },
    });

    const issues: string[] = [];

    for (const proof of proofs) {
      const meta = proof.metadata as Record<string, unknown> | null;
      if (!meta?.ocrScore) continue;

      const ocrScore = String(meta.ocrScore);
      const scoreParts = ocrScore.split('-').map((s) => parseInt(s.trim(), 10));

      if (scoreParts.length === 2) {
        const [ocrP1, ocrP2] = scoreParts;
        const scoreDiff =
          Math.abs(ocrP1 - submittedPlayer1Score) +
          Math.abs(ocrP2 - submittedPlayer2Score);

        const totalScore = submittedPlayer1Score + submittedPlayer2Score;
        const threshold = totalScore > 0 ? totalScore * 0.1 : 1;

        if (scoreDiff > threshold) {
          issues.push(
            `OCR score (${ocrScore}) differs from submitted score (${submittedPlayer1Score}-${submittedPlayer2Score}) by more than 10%`,
          );
        }
      }
    }

    return {
      isAligned: issues.length === 0,
      issues,
    };
  }
}
