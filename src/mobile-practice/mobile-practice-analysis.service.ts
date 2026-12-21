import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { OllamaVisionService } from '../match-proof/ollama-vision.service';
import {
  assessRecording,
  comparePractice,
  practicePrompt,
} from './mobile-practice-analysis';
import { samplePractice } from './mobile-practice-analysis-media';
import { MobilePracticeStorageService } from './mobile-practice-storage.service';
import { cohort } from './mobile-practice.service';

type Result = ReturnType<typeof comparePractice>;
type Lease = { attempt: number; retryAt: number; authoritative: false };

@Injectable()
export class MobilePracticeAnalysisService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: MobilePracticeStorageService,
    private readonly vision: OllamaVisionService,
  ) {}

  @Cron('*/30 * * * * *', { waitForCompletion: true })
  async processNext() {
    const ids = cohort();
    if (ids.length < 2) return;
    const sessions = this.prisma.mobilePracticeSession;
    const scope = {
      submittedAt: { not: null },
      consentA: true,
      consentB: true,
      playerAId: { in: ids },
      playerBId: { in: ids },
      expiresAt: { gt: new Date() },
    };
    const s = await sessions.findFirst({
      where: {
        ...scope,
        OR: [
          { analysis: { equals: Prisma.DbNull } },
          { analysis: { path: ['retryAt'], lte: Date.now() } },
          { duplicate: true, analysis: { path: ['duplicate'], equals: false } },
          {
            reportA: { not: Prisma.DbNull },
            analysis: { path: ['reportedA'], equals: false },
          },
          {
            reportB: { not: Prisma.DbNull },
            analysis: { path: ['reportedB'], equals: false },
          },
        ],
      },
      orderBy: { submittedAt: 'asc' },
    });
    if (!s) return;
    const previous = s.analysis as Result | Lease | null;
    // Compare-and-swap keeps decoding outside transactions. An expired lease
    // consumes an attempt even if a worker died before writing a result.
    const save = (expected: Result | Lease | null, analysis: Result | Lease) =>
      sessions.updateMany({
        where: {
          ...scope,
          id: s.id,
          expiresAt: { gt: new Date() },
          analysis: { equals: expected ?? Prisma.DbNull },
        },
        data: { analysis },
      });
    if (previous && 'evidence' in previous) {
      await save(previous, comparePractice(s, previous.evidence));
      return;
    }
    const attempt = (previous?.attempt ?? 0) + 1;
    if (attempt > 2) {
      await save(previous, comparePractice(s, null));
      return;
    }
    const lease: Lease = {
      attempt,
      retryAt: Date.now() + 240000,
      authoritative: false,
    };
    if (!(await save(previous, lease)).count) return;
    let evidence: Result['evidence'] = null;
    try {
      const path = await this.storage.getVideoPath(s.id);
      const { frames, offsets, duration } = await samplePractice(
        path,
        s.totalBytes,
      );
      if (
        s.expiresAt <= new Date() ||
        !cohort().includes(s.playerAId) ||
        !s.playerBId ||
        !cohort().includes(s.playerBId)
      )
        return;
      const raw = await this.vision.reviewPrivateFrames(
        practicePrompt(offsets),
        frames,
      );
      evidence = assessRecording(s, raw, offsets, duration);
    } catch {
      // Do not log decoder paths, prompts, image payloads or provider errors.
      if (attempt < 2) return;
    }
    await save(lease, comparePractice(s, evidence));
  }
}
