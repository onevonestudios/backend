import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  SpectatorChatMessageKind,
  SpectatorPollChoice,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import { PrismaService } from '../database/prisma.service';
import { SpectatorGateway } from '../gateway/spectator.gateway';
import { LeaguesService } from './leagues.service';
import type { PostSpectatorChatDto } from './dto/spectator-live.dto';
import { SPECTATOR_ALLOWED_EMOJI_SET } from './spectator-chat-emojis.data';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MAX_TEXT_LEN = 280;

@Injectable()
export class SpectatorLiveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly leaguesService: LeaguesService,
    private readonly spectatorGateway: SpectatorGateway,
  ) {}

  private guestLabel(spectatorId: string): string {
    const tail = spectatorId.replace(/-/g, '').slice(-4).toUpperCase();
    return `Guest ··${tail}`;
  }

  private async requireSpectatorContext(matchId: string) {
    const ctx = await this.leaguesService.getPublicSpectatorLiveByMatchId(matchId);
    if (!ctx) {
      throw new NotFoundException('Live stream is not available for this match');
    }
    return ctx;
  }

  private async requireLiveInteractions(matchId: string) {
    const ctx = await this.requireSpectatorContext(matchId);
    if (!ctx.interactionsOpen) {
      throw new ForbiddenException(
        'Spectator chat and voting are only available during the live broadcast',
      );
    }
    return ctx;
  }

  /**
   * Rows should use Match.id, but some environments stored MatchRoom.id by mistake.
   * Read path accepts either so history still appears on the watch page.
   */
  private async spectatorChatMatchIdKeys(matchId: string): Promise<string[]> {
    const mid = matchId.trim();
    const room = await this.prisma.matchRoom.findUnique({
      where: { matchId: mid },
      select: { id: true },
    });
    if (!room) {
      return [mid];
    }
    return [mid, room.id];
  }

  resolveSpectatorId(headerValue: string | undefined): string {
    const raw = headerValue?.trim();
    if (raw && UUID_V4.test(raw)) {
      return raw;
    }
    throw new BadRequestException('Missing or invalid X-Spectator-Id header');
  }

  issueSpectatorId(existingHeader?: string): { spectatorId: string } {
    const raw = existingHeader?.trim();
    if (raw) {
      if (!UUID_V4.test(raw)) {
        throw new BadRequestException('Invalid X-Spectator-Id');
      }
      return { spectatorId: raw };
    }
    return { spectatorId: randomUUID() };
  }

  async getLiveContext(matchId: string) {
    return this.requireSpectatorContext(matchId);
  }

  async assertSpectatorSessionAllowed(matchId: string): Promise<void> {
    await this.requireLiveInteractions(matchId);
  }

  async listChat(
    matchId: string,
    query: { limit: number; before?: string },
  ): Promise<{
    messages: Array<{
      id: string;
      kind: SpectatorChatMessageKind;
      text: string | null;
      emoji: string | null;
      displayLabel: string | null;
      createdAt: string;
    }>;
    hasMore: boolean;
  }> {
    const mid = matchId.trim();
    await this.requireSpectatorContext(mid);
    const matchIdKeys = await this.spectatorChatMatchIdKeys(mid);
    const take = Math.min(Math.max(query.limit, 1), 100);
    let cursorDate: Date | undefined;
    if (query.before) {
      const ref = await this.prisma.matchSpectatorChatMessage.findFirst({
        where: { id: query.before, matchId: { in: matchIdKeys } },
        select: { createdAt: true },
      });
      if (!ref) {
        throw new BadRequestException('Invalid before cursor');
      }
      cursorDate = ref.createdAt;
    }

    const rows = await this.prisma.matchSpectatorChatMessage.findMany({
      where: {
        matchId: { in: matchIdKeys },
        ...(cursorDate ? { createdAt: { lt: cursorDate } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: take + 1,
      select: {
        id: true,
        kind: true,
        text: true,
        emoji: true,
        displayLabel: true,
        spectatorId: true,
        createdAt: true,
      },
    });

    const hasMore = rows.length > take;
    const slice = hasMore ? rows.slice(0, take) : rows;
    return {
      messages: slice
        .map((m) => ({
          id: m.id,
          kind: m.kind,
          text: m.text,
          emoji: m.emoji,
          displayLabel: m.displayLabel,
          spectatorId: m.spectatorId,
          createdAt: m.createdAt.toISOString(),
        }))
        .reverse(),
      hasMore,
    };
  }

  async postChat(matchId: string, spectatorId: string, dto: PostSpectatorChatDto) {
    await this.requireLiveInteractions(matchId);

    let kind: SpectatorChatMessageKind;
    let text: string | null = null;
    let emoji: string | null = null;

    if (dto.kind === 'TEXT') {
      kind = SpectatorChatMessageKind.TEXT;
      const t = (dto.text ?? '').trim();
      if (!t) {
        throw new BadRequestException('Text is required for TEXT messages');
      }
      if (t.length > MAX_TEXT_LEN) {
        throw new BadRequestException(`Text must be at most ${MAX_TEXT_LEN} characters`);
      }
      text = t;
    } else {
      kind = SpectatorChatMessageKind.EMOJI;
      const e = (dto.emoji ?? '').trim();
      if (!e || !SPECTATOR_ALLOWED_EMOJI_SET.has(e)) {
        throw new BadRequestException('Invalid or disallowed emoji');
      }
      emoji = e;
    }

    const displayLabel = this.guestLabel(spectatorId);

    const created = await this.prisma.matchSpectatorChatMessage.create({
      data: {
        matchId,
        spectatorId,
        displayLabel,
        kind,
        text,
        emoji,
      },
      select: {
        id: true,
        kind: true,
        text: true,
        emoji: true,
        displayLabel: true,
        spectatorId: true,
        createdAt: true,
      },
    });

    const payload = {
      id: created.id,
      kind: created.kind,
      text: created.text,
      emoji: created.emoji,
      displayLabel: created.displayLabel,
      spectatorId: created.spectatorId,
      createdAt: created.createdAt.toISOString(),
    };
    this.spectatorGateway.broadcastChat(matchId, payload);
    return payload;
  }

  async getPoll(matchId: string, spectatorId?: string) {
    await this.requireSpectatorContext(matchId);

    const grouped = await this.prisma.matchSpectatorPollVote.groupBy({
      by: ['choice'],
      where: { matchId },
      _count: { choice: true },
    });

    let votesPlayer1 = 0;
    let votesPlayer2 = 0;
    for (const g of grouped) {
      if (g.choice === SpectatorPollChoice.PLAYER1) votesPlayer1 = g._count.choice;
      if (g.choice === SpectatorPollChoice.PLAYER2) votesPlayer2 = g._count.choice;
    }

    const total = votesPlayer1 + votesPlayer2;
    const percentPlayer1 = total === 0 ? 0 : Math.round((votesPlayer1 / total) * 1000) / 10;
    const percentPlayer2 = total === 0 ? 0 : Math.round((votesPlayer2 / total) * 1000) / 10;

    let myChoice: SpectatorPollChoice | null = null;
    if (spectatorId && UUID_V4.test(spectatorId)) {
      const mine = await this.prisma.matchSpectatorPollVote.findUnique({
        where: {
          matchId_spectatorId: { matchId, spectatorId },
        },
        select: { choice: true },
      });
      myChoice = mine?.choice ?? null;
    }

    return {
      votesPlayer1,
      votesPlayer2,
      totalVotes: total,
      percentPlayer1,
      percentPlayer2,
      myChoice,
    };
  }

  async postVote(
    matchId: string,
    spectatorId: string,
    choice: SpectatorPollChoice,
  ) {
    await this.requireLiveInteractions(matchId);

    try {
      await this.prisma.matchSpectatorPollVote.create({
        data: {
          matchId,
          spectatorId,
          choice,
        },
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException('You have already voted in this poll');
      }
      throw e;
    }

    const poll = await this.getPoll(matchId, spectatorId);
    this.spectatorGateway.broadcastPoll(matchId, {
      votesPlayer1: poll.votesPlayer1,
      votesPlayer2: poll.votesPlayer2,
      totalVotes: poll.totalVotes,
      percentPlayer1: poll.percentPlayer1,
      percentPlayer2: poll.percentPlayer2,
    });
    return poll;
  }
}
