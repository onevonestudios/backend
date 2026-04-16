import { VodAnalysisJobStatus } from '@prisma/client';
import { VodPipelineGateService } from './vod-pipeline-gate.service';
import type { PrismaService } from '../database/prisma.service';
import type { ConfigService } from '../config/config.service';

function makeConfig(overrides: Partial<Record<string, unknown>> = {}) {
  const defaults: Record<string, unknown> = {
    VOD_ANALYSIS_ENABLED: true,
    VOD_PIPELINE_FALLBACK_AFTER_MINUTES: 120,
    VOD_PIPELINE_FALLBACK_MAX_COMPLETED_JOB_RUNS: 5,
    ...overrides,
  };
  return {
    get: (key: string) => defaults[key],
  } as unknown as ConfigService;
}

describe('VodPipelineGateService.shouldDeferMatchFinalization', () => {
  const matchRoomId = 'room_test';

  it('returns false when there are no streams', async () => {
    const prisma = {
      matchStream: {
        count: jest.fn().mockResolvedValue(0),
      },
      matchRoom: { findUnique: jest.fn() },
      vodAnalysisJob: { findUnique: jest.fn() },
    } as unknown as PrismaService;

    const svc = new VodPipelineGateService(prisma, makeConfig());
    await expect(svc.shouldDeferMatchFinalization(matchRoomId)).resolves.toBe(
      false,
    );
    expect(prisma.matchRoom.findUnique).not.toHaveBeenCalled();
  });

  it('returns false when streams exist but no VodAnalysisJob row (deferred enqueue)', async () => {
    const prisma = {
      matchStream: {
        count: jest.fn().mockResolvedValue(1),
      },
      matchRoom: {
        findUnique: jest.fn().mockResolvedValue({
          matchEndedAt: new Date(Date.now() - 60_000),
        }),
      },
      vodAnalysisJob: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
    } as unknown as PrismaService;

    const svc = new VodPipelineGateService(prisma, makeConfig());
    await expect(svc.shouldDeferMatchFinalization(matchRoomId)).resolves.toBe(
      false,
    );
    expect(prisma.vodAnalysisJob.findUnique).toHaveBeenCalledWith({
      where: { matchRoomId },
      select: { status: true, attempts: true },
    });
  });

  it('returns true when job is PENDING and match end is within fallback window', async () => {
    const prisma = {
      matchStream: {
        count: jest.fn().mockResolvedValue(1),
      },
      matchRoom: {
        findUnique: jest.fn().mockResolvedValue({
          matchEndedAt: new Date(Date.now() - 60_000),
        }),
      },
      vodAnalysisJob: {
        findUnique: jest.fn().mockResolvedValue({
          status: VodAnalysisJobStatus.PENDING,
          attempts: 0,
        }),
      },
    } as unknown as PrismaService;

    const svc = new VodPipelineGateService(prisma, makeConfig());
    await expect(svc.shouldDeferMatchFinalization(matchRoomId)).resolves.toBe(
      true,
    );
  });

  it('returns false when job is PENDING but past fallback minutes since match end', async () => {
    const prisma = {
      matchStream: {
        count: jest.fn().mockResolvedValue(1),
      },
      matchRoom: {
        findUnique: jest.fn().mockResolvedValue({
          matchEndedAt: new Date(Date.now() - 200 * 60_000),
        }),
      },
      vodAnalysisJob: {
        findUnique: jest.fn().mockResolvedValue({
          status: VodAnalysisJobStatus.PENDING,
          attempts: 0,
        }),
      },
    } as unknown as PrismaService;

    const svc = new VodPipelineGateService(
      prisma,
      makeConfig({ VOD_PIPELINE_FALLBACK_AFTER_MINUTES: 120 }),
    );
    await expect(svc.shouldDeferMatchFinalization(matchRoomId)).resolves.toBe(
      false,
    );
  });
});
