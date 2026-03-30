import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import sharp from 'sharp';
import { PrismaService } from '../database/prisma.service';

interface DuplicateCheckResult {
  isDuplicate: boolean;
  matchingProofId?: string;
  matchingMatchRoomId?: string;
  reuseCount: number;
}

@Injectable()
export class DuplicateDetectionService {
  private readonly logger = new Logger(DuplicateDetectionService.name);

  constructor(private readonly prisma: PrismaService) {}

  computeFileHash(buffer: Buffer): string {
    return createHash('sha256').update(buffer).digest('hex');
  }

  async computePerceptualHash(imageBuffer: Buffer): Promise<string> {
    try {
      const resized = await sharp(imageBuffer)
        .resize(8, 8, { fit: 'fill' })
        .grayscale()
        .raw()
        .toBuffer();

      const pixels = Array.from(resized);
      const avg = pixels.reduce((a, b) => a + b, 0) / pixels.length;

      let hash = '';
      for (const pixel of pixels) {
        hash += pixel >= avg ? '1' : '0';
      }

      return hash;
    } catch (err) {
      this.logger.warn(`Perceptual hash failed: ${(err as Error).message}`);
      return '';
    }
  }

  async checkDuplicate(
    fileHash: string,
    currentProofId?: string,
  ): Promise<DuplicateCheckResult> {
    const matches = await this.prisma.matchProof.findMany({
      where: {
        fileHash,
        ...(currentProofId ? { id: { not: currentProofId } } : {}),
      },
      select: { id: true, matchRoomId: true },
    });

    return {
      isDuplicate: matches.length > 0,
      matchingProofId: matches[0]?.id,
      matchingMatchRoomId: matches[0]?.matchRoomId,
      reuseCount: matches.length,
    };
  }

  async checkPerceptualDuplicate(
    perceptualHash: string,
    currentProofId?: string,
    threshold = 5,
  ): Promise<DuplicateCheckResult> {
    if (!perceptualHash) {
      return { isDuplicate: false, reuseCount: 0 };
    }

    const allProofs = await this.prisma.matchProof.findMany({
      where: {
        perceptualHash: { not: null },
        ...(currentProofId ? { id: { not: currentProofId } } : {}),
      },
      select: { id: true, matchRoomId: true, perceptualHash: true },
    });

    for (const proof of allProofs) {
      if (!proof.perceptualHash) continue;
      const distance = this.hammingDistance(perceptualHash, proof.perceptualHash);
      if (distance <= threshold) {
        return {
          isDuplicate: true,
          matchingProofId: proof.id,
          matchingMatchRoomId: proof.matchRoomId,
          reuseCount: 1,
        };
      }
    }

    return { isDuplicate: false, reuseCount: 0 };
  }

  private hammingDistance(a: string, b: string): number {
    if (a.length !== b.length) return Infinity;
    let dist = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) dist++;
    }
    return dist;
  }

  async extractImageMetadata(
    imageBuffer: Buffer,
  ): Promise<{ createdAt?: Date; width?: number; height?: number }> {
    try {
      const metadata = await sharp(imageBuffer).metadata();
      let createdAt: Date | undefined;

      if (metadata.exif) {
        try {
          const exifStr = metadata.exif.toString('utf8');
          const dateMatch = exifStr.match(
            /(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/,
          );
          if (dateMatch) {
            createdAt = new Date(
              `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}T${dateMatch[4]}:${dateMatch[5]}:${dateMatch[6]}`,
            );
          }
        } catch {
          // EXIF parsing is best-effort
        }
      }

      return {
        createdAt,
        width: metadata.width,
        height: metadata.height,
      };
    } catch {
      return {};
    }
  }

  isMetadataSuspicious(
    imageCreatedAt: Date | undefined,
    matchStartedAt: Date | null,
  ): boolean {
    if (!imageCreatedAt || !matchStartedAt) return false;
    const diff = matchStartedAt.getTime() - imageCreatedAt.getTime();
    return diff > 24 * 60 * 60 * 1000;
  }
}
