import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaService } from '../database/prisma.service';
import { MobilePracticeReviewController } from './mobile-practice.controller';
import { MobilePracticeService } from './mobile-practice.service';
import {
  CHUNK_LIMIT,
  MobilePracticeStorageService,
} from './mobile-practice-storage.service';

const original = process.env;
const id = 'practice1';
const bytes = Buffer.from(
  '000000186674797069736f6d0000020069736f6d6d703432',
  'hex',
);
const file = (buffer: Buffer) => ({ buffer, mimetype: 'video/mp4' });
const upload = {
  offset: '0',
  total: String(bytes.length),
  uploadId: 'a'.repeat(64),
};

function pilot() {
  const session = {
    id,
    playerAId: 'a',
    playerBId: 'b' as string | null,
    consentA: true,
    consentB: true,
    recorderId: 'a',
    startedAt: new Date(),
    endedAt: new Date(),
    expiresAt: new Date(Date.now() + 60000),
    uploadedBytes: 0,
    submittedAt: null,
    duplicate: false,
    sha256: null,
  };
  const sessions = {
    findFirst: jest.fn().mockResolvedValue(session),
    findUnique: jest.fn().mockResolvedValue(session),
    findUniqueOrThrow: jest.fn().mockResolvedValue(session),
    findMany: jest
      .fn<Promise<{ id: string }[]>, [{ where: object; select: object }]>()
      .mockResolvedValue([{ id }]),
    create: jest.fn(({ data }: { data: object }) =>
      Object.assign(session, data),
    ),
    update: jest.fn(({ data }: { data: object }) =>
      Object.assign(session, data),
    ),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    delete: jest.fn(),
  };
  // Deliberately no competitive models or services in this fixture.
  const db = {
    mobilePracticeSession: sessions,
    mobilePracticeLabel: {
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    gamingPlatformLink: {
      findFirst: jest.fn().mockResolvedValue({ platformId: 'Player' }),
    },
    $transaction: jest.fn(
      (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(db),
    ),
    $queryRaw: jest.fn().mockResolvedValue([{ id }]),
    $executeRaw: jest.fn(),
  };
  const prisma = db as unknown as PrismaService;
  const practice = new MobilePracticeService(prisma);
  const storage = new MobilePracticeStorageService(prisma);
  const review = new MobilePracticeReviewController(prisma, storage);
  const act = (user: string, action: string, invite?: string) =>
    practice.act(user, { action, sessionId: id, invite });
  return { session, sessions, practice, storage, review, db, act };
}

describe('private practice', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'practice-'));
    process.env = {
      ...original,
      FC_MOBILE_PRACTICE: 'true',
      FC_MOBILE_PRACTICE_USER_IDS: 'a, b',
      FC_MOBILE_PRACTICE_DIR: dir,
      FC_MOBILE_PRACTICE_REVIEWER_IDS: 'reviewer',
    };
  });
  afterEach(async () => {
    process.env = original;
    await rm(dir, { recursive: true, force: true });
  });

  it('fails closed without an exact flag and allowlist, before any DB work', async () => {
    const { practice, act, db } = pilot();
    await expect(act('guest', 'join')).rejects.toThrow(ForbiddenException);
    process.env.FC_MOBILE_PRACTICE = '1';
    expect(await practice.status('a')).toEqual({
      eligible: false,
      state: 'IDLE',
    });
    await expect(act('a', 'join')).rejects.toThrow(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('pairs only invited players, restores retries and locks consent, host, invitation and kickoff', async () => {
    const { session, sessions, act, practice } = pilot();
    Object.assign(session, {
      playerBId: null,
      startedAt: null,
      endedAt: null,
      recorderId: null,
      consentA: false,
      consentB: false,
    });
    sessions.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect(await act('a', 'join')).toMatchObject({ state: 'SEARCHING' });
    expect(await act('a', 'join')).toMatchObject({ sessionId: id });
    expect(sessions.create).toHaveBeenCalledTimes(1);
    sessions.findFirst.mockResolvedValueOnce(null);
    sessions.updateMany.mockImplementationOnce(({ data }) => {
      Object.assign(session, data);
      return { count: 1 };
    });
    expect(await act('b', 'join')).toMatchObject({ state: 'PAIRED' });
    expect(sessions.updateMany.mock.calls[0]).toMatchObject([
      { where: { playerBId: null } },
    ]);
    await act('b', 'consent');
    await expect(act('b', 'volunteer')).rejects.toThrow(ConflictException);
    await act('a', 'consent');
    const host = await act('b', 'volunteer');
    expect(host).toMatchObject({ recorder: 'me' });
    expect('challenge' in host && host.challenge).toMatch(/^[A-F0-9]{8}$/);
    await expect(act('a', 'volunteer')).rejects.toThrow(ConflictException);
    await expect(act('a', 'invite', '123')).rejects.toThrow(ConflictException);
    await expect(
      act('b', 'invite', 'https://s.fcm.ea.com.evil.test/abc'),
    ).rejects.toThrow(BadRequestException);
    await expect(act('a', 'ready')).rejects.toThrow(ConflictException);
    const url = 'https://s.fcm.ea.com/abc?key=Original';
    await act('b', 'invite', url);
    expect(await practice.status('a')).toMatchObject({
      invite: url,
      recorder: 'opponent',
    });
    expect(await act('a', 'ready')).toMatchObject({
      state: 'READY',
      ready: true,
    });
    expect(await act('b', 'ready')).toMatchObject({
      state: 'PLAYING',
      invite: null,
    });
    await expect(act('b', 'ready')).rejects.toThrow(ConflictException);
    expect(await act('b', 'end')).toMatchObject({ state: 'ENDED' });
    const report = {
      action: 'report',
      sessionId: id,
      goalsFor: 2,
      goalsAgainst: 1,
    };
    await practice.act('b', report);
    expect(session).toMatchObject({ reportB: { goalsA: 1, goalsB: 2 } });
    expect(await practice.status('a')).not.toHaveProperty('reportB');
    await expect(practice.act('b', report)).rejects.toThrow(ConflictException);
  });

  it('allows a penalty-free exit and rejects expired commands', async () => {
    const { session, act } = pilot();
    expect(await act('b', 'leave')).toEqual({ eligible: true, state: 'IDLE' });
    expect(+session.expiresAt).toBeLessThanOrEqual(Date.now());
    await expect(act('a', 'end')).rejects.toThrow(NotFoundException);
  });

  it('resumes at the committed offset, checks replay bytes and flags duplicate SHA-256', async () => {
    const { storage, sessions, session } = pilot();
    const start = file(bytes.subarray(0, 16));
    const resume = { ...upload, offset: '16' };
    expect(await storage.upload('a', id, upload, start)).toEqual({
      uploadedBytes: 16,
      complete: false,
    });
    expect(await storage.upload('a', id, upload, start)).toEqual({
      uploadedBytes: 16,
      complete: false,
    });
    const changed = Buffer.from(start.buffer);
    changed[15]++;
    await expect(
      storage.upload('a', id, upload, file(changed)),
    ).rejects.toThrow(ConflictException);
    const end = file(bytes.subarray(16));
    await expect(
      storage.upload('a', id, { ...resume, uploadId: 'b'.repeat(64) }, end),
    ).rejects.toThrow(ConflictException);
    sessions.updateMany.mockResolvedValueOnce({ count: 1 });
    expect(await storage.upload('a', id, resume, end)).toEqual({
      uploadedBytes: bytes.length,
      complete: true,
    });
    expect(session).toMatchObject({
      duplicate: true,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    const path = await storage.getVideoPath(id);
    expect(await readFile(path)).toEqual(bytes);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    process.env.FC_MOBILE_PRACTICE = 'false';
    session.expiresAt = new Date(0);
    await storage.purge();
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(sessions.delete).toHaveBeenCalledWith({ where: { id } });
  });

  it('rejects wrong role, missing consent, invalid format, size, gaps and insecure mounts', async () => {
    const { session, storage, sessions } = pilot();
    const send = (user = 'a') => storage.upload(user, id, upload, file(bytes));
    await expect(send('b')).rejects.toThrow(ForbiddenException);
    session.consentB = false;
    await expect(send()).rejects.toThrow(ForbiddenException);
    session.consentB = true;
    await expect(
      storage.upload('a', id, upload, file(Buffer.alloc(24))),
    ).rejects.toThrow(BadRequestException);
    await expect(
      storage.upload('a', id, upload, file(Buffer.alloc(CHUNK_LIMIT + 1))),
    ).rejects.toThrow(BadRequestException);
    await expect(
      storage.upload('a', id, { ...upload, total: '536870913' }, file(bytes)),
    ).rejects.toThrow(BadRequestException);
    await expect(
      storage.upload(
        'a',
        id,
        { ...upload, offset: '1' },
        file(bytes.subarray(1)),
      ),
    ).rejects.toThrow(ConflictException);
    await chmod(dir, 0o755);
    await expect(send()).rejects.toThrow(ServiceUnavailableException);
    expect(sessions.update).not.toHaveBeenCalled();
  });

  it('blinds independent labels, blocks self-review and seals each reviewer once', async () => {
    const { review, sessions, db } = pilot();
    const actor = { id: 'reviewer' };
    await expect(review.pending({ id: 'a' })).rejects.toThrow(
      ForbiddenException,
    );
    await review.pending(actor);
    const { where, select } = sessions.findMany.mock.calls[0][0];
    expect(where).toMatchObject({
      playerAId: { not: 'reviewer' },
      playerBId: { not: 'reviewer' },
      labels: { none: { reviewerId: 'reviewer' } },
    });
    expect(Object.keys(select).sort()).toEqual([
      'challenge',
      'expiresAt',
      'id',
      'nameA',
      'nameB',
    ]);
    await review.submit(actor, id, { verdict: 'INCONCLUSIVE' });
    db.mobilePracticeLabel.createMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      review.submit(actor, id, { verdict: 'APPROVE' }),
    ).rejects.toThrow(ConflictException);
    sessions.findFirst.mockResolvedValueOnce({ labels: [{}] });
    await expect(review.compare(actor, id)).rejects.toThrow(NotFoundException);
  });
});
