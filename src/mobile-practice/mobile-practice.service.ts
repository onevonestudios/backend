import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MobilePracticeSession as Session, Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';

const command = z.strictObject({
  action: z.enum([
    'join',
    'leave',
    'consent',
    'volunteer',
    'invite',
    'ready',
    'end',
    'report',
  ]),
  sessionId: z.string().min(1).max(64).optional(),
  invite: z.string().trim().min(1).max(2048).optional(),
  goalsFor: z.number().int().min(0).max(99).optional(),
  goalsAgainst: z.number().int().min(0).max(99).optional(),
});

export function cohort(list = process.env.FC_MOBILE_PRACTICE_USER_IDS) {
  return process.env.FC_MOBILE_PRACTICE === 'true'
    ? (list ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    : [];
}

export function requireParticipant(id: string) {
  if (!cohort().includes(id)) throw new ForbiddenException();
}

export async function lockSession(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM mobile_practice_sessions WHERE id = ${id} FOR UPDATE`;
  const session = await tx.mobilePracticeSession.findUnique({ where: { id } });
  if (!session || session.expiresAt <= new Date())
    throw new NotFoundException();
  return session;
}

function active(user: string) {
  return {
    expiresAt: { gt: new Date() },
    OR: [
      { playerAId: user, dismissedA: false },
      { playerBId: user, dismissedB: false },
    ],
  };
}

function view(user: string, s: Session | null, eligible = true) {
  if (!s) return { eligible, state: 'IDLE' };
  const a = s.playerAId === user;
  const recorder = s.recorderId === user;
  return {
    eligible,
    state: s.submittedAt
      ? 'SUBMITTED'
      : s.endedAt
        ? 'ENDED'
        : s.startedAt
          ? 'PLAYING'
          : s.invite
            ? 'READY'
            : s.playerBId
              ? 'PAIRED'
              : 'SEARCHING',
    sessionId: s.id,
    opponent: s.playerBId
      ? ((a ? s.nameB : s.nameA) ?? 'Practice player')
      : undefined,
    consented: a ? s.consentA : s.consentB,
    opponentConsented: a ? s.consentB : s.consentA,
    recorder: s.recorderId ? (recorder ? 'me' : 'opponent') : null,
    challenge: s.challenge ?? undefined,
    invite: s.invite,
    ready: a ? s.readyA : s.readyB,
    opponentReady: a ? s.readyB : s.readyA,
    reported: !!(a ? s.reportA : s.reportB),
    uploadedBytes: recorder ? s.uploadedBytes : undefined,
    totalBytes: recorder ? s.totalBytes : undefined,
    expiresAt: s.expiresAt.toISOString(),
  };
}

function invitation(value?: string) {
  if (value && /^[a-z0-9_-]{1,128}$/i.test(value)) return value;
  if (
    value &&
    /^https:\/\/s\.fcm\.ea\.com\//i.test(value) &&
    !/[\s\\\p{Cc}\p{Cf}]/u.test(value)
  ) {
    try {
      const url = new URL(value);
      if (
        url.origin === 'https://s.fcm.ea.com' &&
        decodeURIComponent(url.pathname).replaceAll('/', '').trim()
      )
        return value;
    } catch {
      /* reject malformed escapes */
    }
  }
  throw new BadRequestException('Use an original EA invitation or Match ID');
}

const afterMinutes = (minutes: number) =>
  new Date(Date.now() + minutes * 60000);
function change(
  s: Session,
  user: string,
  c: z.infer<typeof command>,
): Prisma.MobilePracticeSessionUpdateInput {
  const a = s.playerAId === user;
  if (!a && s.playerBId !== user) throw new ForbiddenException();
  if (c.action === 'leave') {
    if (s.submittedAt) return a ? { dismissedA: true } : { dismissedB: true };
    return { expiresAt: new Date(), invite: null };
  }
  if (
    !s.playerBId ||
    !cohort().includes(s.playerAId) ||
    !cohort().includes(s.playerBId)
  )
    throw new ConflictException('Both practice players must be available');
  if (c.action === 'report' && s.endedAt) {
    if (c.goalsFor === undefined || c.goalsAgainst === undefined)
      throw new BadRequestException('Score required');
    if (a ? s.reportA : s.reportB)
      throw new ConflictException('Report already sealed');
    const report = {
      goalsA: a ? c.goalsFor : c.goalsAgainst,
      goalsB: a ? c.goalsAgainst : c.goalsFor,
    };
    return a ? { reportA: report } : { reportB: report };
  }
  if (c.action === 'end' && s.startedAt)
    return s.endedAt
      ? {}
      : { endedAt: new Date(), expiresAt: afterMinutes(1440) };
  if (s.startedAt) throw new ConflictException('Practice has started');
  if (c.action === 'consent')
    return a ? { consentA: true } : { consentB: true };
  if (!s.consentA || !s.consentB)
    throw new ConflictException('Both players must consent');
  if (c.action === 'volunteer') {
    if (s.recorderId === user) return {};
    if (s.recorderId) throw new ConflictException('Recorder already selected');
    return {
      recorderId: user,
      challenge: randomBytes(4).toString('hex').toUpperCase(),
    };
  }
  if (c.action === 'invite' && s.recorderId === user) {
    const invite = invitation(c.invite);
    if (invite === s.invite) return {};
    if (s.invite)
      throw new ConflictException(
        'Rejoin practice to replace a shared invitation',
      );
    return { invite };
  }
  if (c.action === 'ready' && s.invite && s.recorderId) {
    const readyA = a || s.readyA,
      readyB = !a || s.readyB;
    return readyA && readyB
      ? {
          readyA,
          readyB,
          startedAt: new Date(),
          invite: null,
          expiresAt: afterMinutes(120),
        }
      : { readyA, readyB };
  }
  throw new ConflictException('Action unavailable at this stage');
}

@Injectable()
export class MobilePracticeService {
  constructor(private readonly prisma: PrismaService) {}

  async status(user: string) {
    if (!cohort().includes(user)) return view(user, null, false);
    return view(
      user,
      await this.prisma.mobilePracticeSession.findFirst({
        where: active(user),
      }),
    );
  }

  async act(user: string, body: unknown) {
    requireParticipant(user);
    const parsed = command.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException('Invalid practice action');
    const c = parsed.data;
    if (c.action === 'join') return this.join(user);
    const id = c.sessionId;
    if (!id) throw new BadRequestException('Session required');
    return this.prisma.$transaction(async (tx) => {
      const s = await lockSession(tx, id);
      const data = change(s, user, c);
      const updated = await tx.mobilePracticeSession.update({
        where: { id },
        data,
      });
      return view(user, c.action === 'leave' ? null : updated);
    });
  }

  private join(user: string) {
    return this.prisma.$transaction(async (tx) => {
      // Only practice joins share this lock, including retries on other instances.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(49213, 1219)`;
      const sessions = tx.mobilePracticeSession;
      const current = await sessions.findFirst({ where: active(user) });
      if (current) return view(user, current);
      const link = await tx.gamingPlatformLink.findFirst({
        where: {
          userId: user,
          gameVersion: 'FC_MOBILE',
          platform: { in: ['IOS', 'ANDROID', 'MOBILE'] },
        },
        select: { platformId: true },
        orderBy: { updatedAt: 'desc' },
      });
      const waiting = await sessions.findFirst({
        where: {
          playerAId: { in: cohort(), not: user },
          playerBId: null,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'asc' },
      });
      if (waiting) {
        const paired = await sessions.updateMany({
          where: {
            id: waiting.id,
            playerBId: null,
            expiresAt: { gt: new Date() },
          },
          data: {
            playerBId: user,
            nameB: link?.platformId,
            expiresAt: afterMinutes(30),
          },
        });
        if (paired.count)
          return view(
            user,
            await sessions.findUniqueOrThrow({ where: { id: waiting.id } }),
          );
      }
      return view(
        user,
        await sessions.create({
          data: {
            playerAId: user,
            nameA: link?.platformId,
            expiresAt: afterMinutes(10),
          },
        }),
      );
    });
  }
}
