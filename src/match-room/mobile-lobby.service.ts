import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';

const CLAIM_MS = 5 * 60_000;
const HOST_GRACE_MS = 60_000;
const SETUP_GRACE_MS = 30 * 60_000;
const invitationCommand = z.strictObject({
  action: z.enum(['claim', 'takeover', 'share', 'confirm', 'release']),
  revision: z.number().int().nonnegative(),
  code: z.string().trim().max(128).optional(),
  url: z.string().trim().max(2048).optional(),
});
const commandSchema = z.union([
  invitationCommand,
  z.strictObject({
    action: z.literal('ready'),
    revision: z.number().int().positive(),
    side: z.enum(['HOME', 'AWAY']),
    kitColor: z.string().trim().min(1).max(64).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  }),
]);
export type MobileLobbyCommand = z.infer<typeof commandSchema>;

const roomSelect = {
  id: true,
  status: true,
  mobileMatchdayV2: true,
  streamSetupDeadlineAt: true,
  playerAJoinedAt: true,
  playerBJoinedAt: true,
  player1Side: true,
  player2Side: true,
  matchStartedAt: true,
  mobileLobbyRevision: true,
  mobileLobbyConfirmedP1: true,
  mobileLobbyConfirmedP2: true,
  mobileLobby: true,
  match: {
    select: {
      status: true,
      player1Id: true,
      player2Id: true,
      mobileDailyMatch: { select: { matchId: true } },
    },
  },
} satisfies Prisma.MatchRoomSelect;
type LobbyRoom = Prisma.MatchRoomGetPayload<{ select: typeof roomSelect }>;

// ACTIVE rooms can outlive their initial expiry through the stream setup grace.
function closedRoom(now: Date): Prisma.MatchRoomWhereInput {
  return {
    OR: [
      { status: { in: ['EXPIRED', 'COMPLETED'] } },
      { matchEndedAt: { not: null } },
      { forfeitResolvedAt: { not: null } },
      {
        match: {
          status: { notIn: ['SCHEDULED', 'ROOM_ACTIVE', 'IN_PROGRESS'] },
        },
      },
      {
        matchStartedAt: null,
        expiresAt: { lte: now },
        OR: [
          { status: 'WAITING' },
          { streamSetupDeadlineAt: null },
          {
            streamSetupDeadlineAt: {
              lte: new Date(now.getTime() - SETUP_GRACE_MS),
            },
          },
        ],
      },
    ],
  };
}

function present(room: LobbyRoom, now: Date) {
  const invite = room.mobileLobby;
  const active = invite?.expiresAt && invite.expiresAt <= now ? null : invite;
  // Only unshared claims have an expiry. Derive the grace period from the
  // original claim so refreshing the page never restarts the timer.
  const takeoverAt = active?.expiresAt
    ? active.expiresAt.getTime() - CLAIM_MS + HOST_GRACE_MS
    : null;
  return {
    takeoverInSeconds: takeoverAt === null
      ? null
      : Math.max(0, Math.ceil((takeoverAt - now.getTime()) / 1000)),
    revision: room.mobileLobbyRevision,
    hostId: active?.hostId ?? null,
    code: active?.code ?? null,
    url: active?.url ?? null,
    confirmedPlayer1: room.mobileLobbyConfirmedP1,
    confirmedPlayer2: room.mobileLobbyConfirmedP2,
    expiresAt: active?.expiresAt?.toISOString() ?? null,
  };
}

function invitationUrl(raw: string): string {
  const invalid = new BadRequestException(
    'Use an official FC Mobile invitation link',
  );
  if (!/^https:\/\/s\.fcm\.ea\.com\//i.test(raw) || /[\s\\\p{Cc}]/u.test(raw)) {
    throw invalid;
  }
  try {
    const url = new URL(raw);
    if (
      url.origin !== 'https://s.fcm.ea.com' ||
      !decodeURIComponent(url.pathname).replaceAll('/', '').trim() ||
      url.href.length > 2048
    ) {
      throw invalid;
    }
    return url.href;
  } catch {
    throw invalid;
  }
}

@Injectable()
export class MobileLobbyService {
  constructor(private readonly prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async cleanup() {
    const now = new Date();
    await this.prisma.mobileLobby.deleteMany({
      where: {
        OR: [{ expiresAt: { lte: now } }, { matchRoom: closedRoom(now) }],
      },
    });
  }

  private async load(
    tx: Prisma.TransactionClient,
    roomCode: string,
    userId: string,
    now: Date,
  ) {
    const room = await tx.matchRoom.findUnique({
      where: { roomCode, NOT: closedRoom(now) },
      select: roomSelect,
    });
    if (!room?.match.mobileDailyMatch)
      throw new NotFoundException('Mobile room not found');
    if (userId !== room.match.player1Id && userId !== room.match.player2Id) {
      throw new ForbiddenException(
        'Only the two players can access this lobby',
      );
    }
    return room;
  }

  async get(roomCode: string, userId: string) {
    // Prisma may read the private relation in a separate query.
    return this.prisma.$transaction(
      async (tx) => {
        const now = new Date();
        return present(await this.load(tx, roomCode, userId, now), now);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async update(roomCode: string, userId: string, input: MobileLobbyCommand) {
    const parsed = commandSchema.safeParse(input);
    if (!parsed.success) throw new BadRequestException('Invalid lobby command');
    const command = parsed.data;
    if (
      command.action !== 'ready' &&
      command.action !== 'share' &&
      (command.code !== undefined || command.url !== undefined)
    ) {
      throw new BadRequestException('Only share accepts invitation details');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Serialize against kickoff and other writers before reading the revision.
        await tx.$queryRaw`SELECT id FROM match_rooms WHERE "roomCode" = ${roomCode} FOR UPDATE`;
        const now = new Date();
        const room = await this.load(tx, roomCode, userId, now);
        if (room.matchStartedAt || room.match.status === 'IN_PROGRESS') {
          throw new ConflictException('Lobby is locked after kickoff');
        }
        const current = present(room, now);
        if (current.revision !== command.revision) {
          throw new ConflictException('Lobby changed. Refresh and try again');
        }
        const data = await this.transition(
          tx,
          room,
          current,
          userId,
          command,
          now,
        );
        const updated = await tx.matchRoom.update({
          where: { id: room.id },
          data,
          select: roomSelect,
        });
        return present(updated, now);
      });
    } catch (error) {
      // Unique indexes resolve concurrent shares in different rooms.
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002')
          throw new ConflictException('Invitation already in use');
        // Cleanup can remove a claim at the exact lease boundary.
        if (error.code === 'P2025' || error.code === 'P2017') {
          throw new ConflictException('Lobby changed. Refresh and try again');
        }
      }
      throw error;
    }
  }

  private async transition(
    tx: Prisma.TransactionClient,
    room: LobbyRoom,
    current: ReturnType<typeof present>,
    userId: string,
    command: MobileLobbyCommand,
    now: Date,
  ): Promise<Prisma.MatchRoomUpdateInput> {
    if (command.action === 'ready') {
      if (!room.mobileMatchdayV2)
        throw new BadRequestException('Quick setup is not enabled for this room');
      if (!room.streamSetupDeadlineAt || room.streamSetupDeadlineAt <= now)
        throw new ConflictException('Stream setup time has expired');
      if (room.status !== 'ACTIVE' || room.match.status !== 'ROOM_ACTIVE' ||
          !room.playerAJoinedAt || !room.playerBJoinedAt) {
        throw new ConflictException('Both players must join before readying up');
      }
      if (!current.code && !current.url)
        throw new ConflictException('No invitation to confirm');
      const isP1 = room.match.player1Id === userId;
      if (command.side === (isP1 ? room.player2Side : room.player1Side))
        throw new ConflictException('That side is already taken by your opponent');
      // This command explicitly reconfirms the caller's new presentation.
      // Kickoff compares both presentations again after the stream probe.
      return isP1
        ? { player1Side: command.side, player1KitColor: command.kitColor, mobileLobbyConfirmedP1: true }
        : { player2Side: command.side, player2KitColor: command.kitColor, mobileLobbyConfirmedP2: true };
    }
    if (command.action === 'confirm') {
      if (room.mobileMatchdayV2)
        throw new BadRequestException('Confirm your invitation, side and kit together');
      if (!current.code && !current.url)
        throw new ConflictException('No invitation to confirm');
      // Acknowledgements belong to the same revision, including retries.
      return room.match.player1Id === userId
        ? { mobileLobbyConfirmedP1: true }
        : { mobileLobbyConfirmedP2: true };
    }

    const reset = {
      mobileLobbyRevision: { increment: 1 },
      mobileLobbyConfirmedP1: false,
      mobileLobbyConfirmedP2: false,
      player1Side: null,
      player2Side: null,
      player1KitColor: null,
      player2KitColor: null,
    };
    if (command.action === 'claim' || command.action === 'takeover') {
      if (command.action === 'takeover') {
        if (!current.hostId || current.hostId === userId || current.takeoverInSeconds !== 0) {
          throw new ConflictException('Hosting takeover is not available');
        }
      } else if (current.hostId) {
        throw new ConflictException('Lobby already has a host');
      }
      const claim = {
        hostId: userId,
        expiresAt: new Date(now.getTime() + CLAIM_MS),
      };
      return {
        ...reset,
        mobileLobby: { upsert: { create: claim, update: claim } },
      };
    }
    if (!current.hostId) throw new ConflictException('Claim the lobby first');
    if (current.hostId !== userId)
      throw new ForbiddenException('Only the host can do that');
    if (command.action === 'release') {
      return { ...reset, mobileLobby: { delete: true } };
    }

    const code = command.code || null;
    const url = command.url ? invitationUrl(command.url) : null;
    if (!code && !url)
      throw new BadRequestException('Provide a lobby code or invitation link');
    if (code && /[\p{Cc}\p{Cf}]|:\/\/|^www\./iu.test(code)) {
      throw new BadRequestException('Invalid lobby code');
    }
    const codeKey = code?.normalize('NFKC').toUpperCase() ?? null;
    if (
      codeKey &&
      (await tx.matchRoom.findFirst({
        where: {
          NOT: closedRoom(now),
          OR: [{ roomCode: codeKey }, { verificationCode: codeKey }],
        },
        select: { id: true },
      }))
    ) {
      throw new BadRequestException(
        'Use the in-game lobby code, not a room or stream code',
      );
    }
    // Free keys immediately if a room ended since the last cleanup tick.
    await tx.mobileLobby.deleteMany({
      where: {
        matchRoom: closedRoom(now),
        OR: [...(codeKey ? [{ codeKey }] : []), ...(url ? [{ url }] : [])],
      },
    });
    return {
      ...reset,
      mobileLobby: { update: { code, codeKey, url, expiresAt: null } },
    };
  }
}
