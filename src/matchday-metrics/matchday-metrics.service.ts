import { Injectable, NotFoundException } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { createHash } from 'node:crypto';
import { AnalyticsService } from '../analytics/analytics.service';
import { PrismaService } from '../database/prisma.service';
import { mobileEvidence } from '../match-proof/mobile-vod.util';
import type { Observation } from './matchday-metrics.controller';

type Lifecycle = 'paired' | 'kickoff' | 'ended' | 'expired' | 'confirmed';

@Injectable()
export class MatchdayMetricsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
  ) {}

  // Lifecycle events are server-only, including automatic kickoff with both apps hidden.
  @OnEvent('match.room.created')
  paired({ matchId }: { matchId: string }) {
    return this.capture(matchId, 'paired');
  }

  @OnEvent('match.room.started')
  kickoff({ matchId }: { matchId: string }) {
    return this.capture(matchId, 'kickoff');
  }

  @OnEvent('match.room.ended')
  ended({ matchId }: { matchId: string }) {
    return this.capture(matchId, 'ended');
  }

  @OnEvent('match.room.expired')
  expired({ matchId }: { matchId: string }) {
    return this.capture(matchId, 'expired');
  }

  @OnEvent('match.result.confirmed')
  confirmed({ matchId }: { matchId: string }) {
    return this.capture(matchId, 'confirmed');
  }

  observe(userId: string, observation: Observation) {
    if (!userId) throw new NotFoundException();
    return this.capture(
      observation.matchId,
      observation.event,
      userId,
      observation.device,
    );
  }

  private async capture(
    matchId: string,
    event: Lifecycle | Observation['event'],
    userId?: string,
    device?: Observation['device'],
  ) {
    if (!matchId) return;
    const room = await this.prisma.matchRoom.findUnique({
      where: { matchId },
      select: {
        mobileMatchdayV2: true,
        status: true,
        forfeitType: true,
        matchStartedAt: true,
        matchEndedAt: true,
        disconnectReportedAt: true,
        player1StreamActivatedAt: true,
        player2StreamActivatedAt: true,
        mobileLobby: { select: { hostId: true, expiresAt: true } },
        mobileStreamEvidence: true,
        match: {
          select: {
            player1Id: true,
            player2Id: true,
            mobileDailyMatch: { select: { pairedAt: true } },
          },
        },
      },
    });
    const pairedAt = room?.match.mobileDailyMatch?.pairedAt;
    if (!room || !pairedAt) {
      if (userId) throw new NotFoundException();
      return;
    }
    const { player1Id, player2Id } = room.match;
    if (userId && userId !== player1Id && userId !== player2Id)
      throw new NotFoundException();
    const started = room.matchStartedAt;
    const abandoned =
      !started && (room.forfeitType !== 'NONE' || room.status === 'EXPIRED');
    if (event === 'kickoff' && !started) return;
    if (event === 'disconnect_seen' && !room.disconnectReportedAt) return;
    if (
      event === 'closed' &&
      !abandoned &&
      !room.matchEndedAt &&
      room.status !== 'COMPLETED'
    )
      return;
    if (
      (event === 'manual_action' || event === 'foreground_return') &&
      (started || abandoned)
    )
      return;

    const evidence = mobileEvidence.safeParse(room.mobileStreamEvidence);
    const lobby = room.mobileLobby;
    const host =
      lobby?.expiresAt && lobby.expiresAt <= (started ?? new Date())
        ? null
        : lobby?.hostId;
    const matchKey = createHash('sha256')
      .update(`matchday:${matchId}`)
      .digest('hex');
    for (const id of userId ? [userId] : [player1Id, player2Id]) {
      const firstSide = id === player1Id;
      const activated = firstSide
        ? room.player1StreamActivatedAt
        : room.player2StreamActivatedAt;
      const prior =
        event === 'paired' || event === 'opened'
          ? await this.prisma.mobileDailyMatch.findFirst({
              where: {
                pairedAt: { lt: pairedAt },
                OR: [{ player1Id: id }, { player2Id: id }],
              },
              select: { id: true },
            })
          : undefined;
      // Distinct only within this pairing. Never spread the request, lobby or evidence.
      this.analytics.capture(
        `matchday:${matchKey}:${firstSide ? 1 : 2}`,
        `mobile_matchday_${event}`,
        {
          $process_person_profile: false,
          matchKey,
          mobileMatchdayV2: room.mobileMatchdayV2,
          ...(device && { device }),
          ...(prior !== undefined && {
            experience: prior ? 'returning' : 'first',
          }),
          lobbyRole: !host ? 'unknown' : host === id ? 'host' : 'guest',
          streamRole: evidence.success
            ? evidence.data.streams.some((s) => s.playerId === id)
              ? 'streamer'
              : 'non_streamer'
            : activated
              ? 'activated'
              : 'not_activated',
          ...(started &&
            started >= pairedAt && {
              pairingToKickoffMs: started.getTime() - pairedAt.getTime(),
            }),
          abandoned,
          disconnectReported: !!room.disconnectReportedAt,
          evidenceGapCount: evidence.success ? evidence.data.gaps.length : null,
        },
      );
    }
  }
}
