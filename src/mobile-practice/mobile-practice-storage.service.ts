import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { open, realpath, rm, stat } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import {
  cohort,
  lockSession,
  requireParticipant,
} from './mobile-practice.service';

export const CHUNK_LIMIT = 4 * 1024 * 1024;
const maxBytes = 512 * 1024 * 1024;
const bytes = z
  .string()
  .regex(/^(0|[1-9]\d{0,8})$/)
  .transform(Number);
const part = z.strictObject({
  offset: bytes,
  total: bytes,
  uploadId: z
    .string()
    .regex(/^[a-f0-9]{64}$/i)
    .toLowerCase(),
});

// Provision a dedicated, persistent 0700 mount shared by API and analysis workers.
async function privatePath(id: string) {
  if (!/^[a-z0-9_-]{1,64}$/i.test(id)) throw new BadRequestException();
  const dir = process.env.FC_MOBILE_PRACTICE_DIR;
  const unavailable = new ServiceUnavailableException(
    'Private recording storage unavailable',
  );
  if (!dir || !isAbsolute(dir)) throw unavailable;
  const root = await realpath(dir).catch(() => {
    throw unavailable;
  });
  const info = await stat(root);
  const publicPath = join(process.cwd(), process.env.UPLOAD_DEST ?? 'uploads');
  const uploads = await realpath(publicPath).catch(() => publicPath);
  const cwd = await realpath(process.cwd());
  if (
    !info.isDirectory() ||
    info.mode & 0o077 ||
    [cwd, uploads].some((base) => root === base || root.startsWith(base + sep))
  )
    throw unavailable;
  return join(root, `${id}.video`);
}

async function digest(path: string) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(path)) hash.update(data);
  return hash.digest('hex');
}

function validateHeader(data: Buffer) {
  if (
    data.length < 16 ||
    data.toString('latin1', 4, 8) !== 'ftyp' ||
    !/^(isom|iso[2-9]|mp4[12]|avc1|qt {2}|M4V )$/.test(
      data.toString('latin1', 8, 12),
    )
  )
    throw new BadRequestException('Use an MP4 or MOV recording');
}

async function writeChunk(
  path: string,
  offset: number,
  data: Buffer,
  retry: boolean,
) {
  const flags = retry
    ? constants.O_RDONLY
    : constants.O_RDWR | (offset === 0 ? constants.O_CREAT : 0);
  const file = await open(path, flags | constants.O_NOFOLLOW, 0o600);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < offset || info.mode & 0o077)
      throw new ConflictException('Recording unavailable');
    if (retry) {
      const original = Buffer.alloc(data.length);
      const { bytesRead } = await file.read(original, 0, data.length, offset);
      if (bytesRead !== data.length || !original.equals(data))
        throw new ConflictException('Chunk does not match');
      return;
    }
    // Restore the committed offset after a process crash or DB rollback.
    if (info.size !== offset) await file.truncate(offset);
    const { bytesWritten } = await file.write(data, 0, data.length, offset);
    if (bytesWritten !== data.length)
      throw new ServiceUnavailableException('Incomplete write');
    await file.sync();
  } finally {
    await file.close();
  }
}

@Injectable()
export class MobilePracticeStorageService {
  private readonly logger = new Logger(MobilePracticeStorageService.name);
  constructor(private readonly prisma: PrismaService) {}

  async upload(
    user: string,
    id: string,
    body: unknown,
    file?: Pick<Express.Multer.File, 'buffer' | 'mimetype'>,
  ) {
    requireParticipant(user);
    const parsed = part.safeParse(body);
    if (
      !parsed.success ||
      !file?.buffer?.length ||
      file.buffer.length > CHUNK_LIMIT ||
      !['video/mp4', 'video/quicktime', 'video/x-m4v'].includes(file.mimetype)
    )
      throw new BadRequestException('Expected an MP4 or MOV chunk up to 4 MiB');
    const { offset, total, uploadId } = parsed.data;
    const next = offset + file.buffer.length;
    if (total > maxBytes || next > total)
      throw new BadRequestException('Invalid recording size (512 MiB maximum)');
    if (!offset) validateHeader(file.buffer);
    return this.prisma.$transaction(
      async (tx) => {
        const s = await lockSession(tx, id);
        if (
          s.recorderId !== user ||
          !s.endedAt ||
          !s.consentA ||
          !s.consentB ||
          !s.playerBId ||
          !cohort().includes(s.playerAId) ||
          !cohort().includes(s.playerBId)
        )
          throw new ForbiddenException();
        if (
          (s.uploadId && (uploadId !== s.uploadId || total !== s.totalBytes)) ||
          offset > s.uploadedBytes ||
          (offset < s.uploadedBytes && next > s.uploadedBytes)
        )
          throw new ConflictException(
            'Resume the original file at the confirmed offset',
          );
        const path = await privatePath(s.id);
        const retry = offset < s.uploadedBytes;
        await writeChunk(path, offset, file.buffer, retry);
        if (retry)
          return { uploadedBytes: s.uploadedBytes, complete: !!s.submittedAt };
        const complete = next === total;
        let sha256: string | undefined;
        let duplicate = false;
        if (complete) {
          sha256 = await digest(path);
          // Serialize equal digests even when two final chunks arrive concurrently.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(49214, hashtext(${sha256}))`;
          const previous = await tx.mobilePracticeSession.updateMany({
            where: { sha256 },
            data: { duplicate: true },
          });
          duplicate = previous.count > 0;
        }
        if (s.expiresAt <= new Date()) throw new NotFoundException();
        await tx.mobilePracticeSession.update({
          where: { id },
          data: {
            uploadId,
            totalBytes: total,
            uploadedBytes: next,
            sha256,
            duplicate,
            ...(complete
              ? {
                  submittedAt: new Date(),
                  expiresAt: new Date(Date.now() + 7 * 86400000),
                }
              : {}),
          },
        });
        return { uploadedBytes: next, complete };
      },
      { timeout: 60000 },
    );
  }

  // Internal only. Workers must treat the container as untrusted and never publish paths.
  async getVideoPath(sessionId: string) {
    if (process.env.FC_MOBILE_PRACTICE !== 'true')
      throw new ForbiddenException();
    const s = await this.prisma.mobilePracticeSession.findFirst({
      where: {
        id: sessionId,
        submittedAt: { not: null },
        expiresAt: { gt: new Date() },
        consentA: true,
        consentB: true,
      },
      select: { id: true, totalBytes: true },
    });
    if (!s) throw new NotFoundException();
    const path = await privatePath(s.id);
    const info = await stat(path).catch(() => null);
    if (
      !info?.isFile() ||
      info.size !== s.totalBytes ||
      info.mode & 0o077 ||
      (await realpath(path)) !== path
    )
      throw new NotFoundException();
    return path;
  }

  // Keep deletion running when the pilot is disabled. Do not forget failed unlinks.
  @Cron('*/5 * * * *', { waitForCompletion: true })
  async purge() {
    const expired = await this.prisma.mobilePracticeSession.findMany({
      where: { expiresAt: { lte: new Date() } },
      select: { id: true },
      orderBy: { expiresAt: 'asc' },
      take: 200,
    });
    for (const { id } of expired) {
      try {
        await this.prisma.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM mobile_practice_sessions WHERE id=${id} AND "expiresAt" <= ${new Date()} FOR UPDATE SKIP LOCKED`;
          if (!rows.length) return;
          const session = await tx.mobilePracticeSession.findUniqueOrThrow({
            where: { id },
          });
          if (session.endedAt) await rm(await privatePath(id), { force: true });
          await tx.mobilePracticeSession.delete({ where: { id } });
        });
      } catch {
        this.logger.error('Practice deletion failed; will retry');
      }
    }
  }
}
