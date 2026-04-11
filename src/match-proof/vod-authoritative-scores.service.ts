import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { vodBroadcastToPlayerScores } from './vod-gaming-identity.util';

export type VodAuthoritativeScores = {
  player1Score: number;
  player2Score: number;
};

type StreamSummary = Record<string, unknown>;

function asNumber(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return v;
}

/**
 * When VOD analysis is trustworthy, expose final HUD scores as P1/P2 for MatchResult.
 * Falls back to live room input when VOD is missing, sides unset, streams disagree, etc.
 */
@Injectable()
export class VodAuthoritativeScoresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  async resolveForRoom(matchRoomId: string): Promise<VodAuthoritativeScores | null> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: {
        player1Side: true,
        player2Side: true,
        match: { select: { player1Id: true, player2Id: true } },
      },
    });
    if (!room) return null;

    const player1Id = room.match.player1Id;
    const player2Id = room.match.player2Id;

    const streams = await this.prisma.matchStream.findMany({
      where: { matchRoomId, contentAnalysisStatus: 'COMPLETED' },
      select: { contentAnalysisSummary: true },
    });
    if (streams.length === 0) return null;

    const candidates: VodAuthoritativeScores[] = [];

    for (const row of streams) {
      const summary = row.contentAnalysisSummary as StreamSummary | null;
      if (!summary || typeof summary !== 'object') continue;

      if (summary.dualStreamDivergent === true) {
        return null;
      }

      if (summary.monotonicityOk !== true) continue;

      const samples = asNumber(summary.timelineSampleCount);
      const fromAgentHudFallback = summary.finalHudFromAgentFallback === true;
      if (samples != null && samples < 2 && !fromAgentHudFallback) continue;

      const verified = summary.verificationCodeFound === true;
      const enoughSamples = samples != null && samples >= 8;
      if (!verified && !enoughSamples) continue;

      const fh = asNumber(summary.finalHomeScore);
      const fa = asNumber(summary.finalAwayScore);
      if (fh == null || fa == null) continue;

      const mapped = vodBroadcastToPlayerScores(
        fh,
        fa,
        player1Id,
        player2Id,
        room.player1Side,
        room.player2Side,
      );
      if (!mapped) return null;

      candidates.push(mapped);
    }

    if (candidates.length === 0) {
      return this.resolveFromAgentScores(streams, player1Id, player2Id, room);
    }

    const first = candidates[0]!;
    for (let i = 1; i < candidates.length; i++) {
      const c = candidates[i]!;
      if (
        c.player1Score !== first.player1Score ||
        c.player2Score !== first.player2Score
      ) {
        return null;
      }
    }

    return first;
  }

  private resolveFromAgentScores(
    streams: Array<{ contentAnalysisSummary: unknown }>,
    player1Id: string,
    player2Id: string,
    room: { player1Side: string | null; player2Side: string | null },
  ): VodAuthoritativeScores | null {
    const minConf = this.configService.get('VOD_SCORE_AGENT_MIN_CONFIDENCE');
    const agentCandidates: VodAuthoritativeScores[] = [];

    for (const row of streams) {
      const summary = row.contentAnalysisSummary as StreamSummary | null;
      if (!summary || typeof summary !== 'object') continue;
      if (summary.dualStreamDivergent === true) return null;

      const agentHome = asNumber(summary.agentFinalHomeScore);
      const agentAway = asNumber(summary.agentFinalAwayScore);
      const agentConf = asNumber(summary.agentConfidence);
      if (agentHome == null || agentAway == null) continue;
      if (agentConf == null || agentConf < minConf) continue;

      const mapped = vodBroadcastToPlayerScores(
        agentHome,
        agentAway,
        player1Id,
        player2Id,
        room.player1Side,
        room.player2Side,
      );
      if (!mapped) return null;
      agentCandidates.push(mapped);
    }

    if (agentCandidates.length === 0) return null;

    const first = agentCandidates[0]!;
    for (let i = 1; i < agentCandidates.length; i++) {
      const c = agentCandidates[i]!;
      if (
        c.player1Score !== first.player1Score ||
        c.player2Score !== first.player2Score
      ) {
        return null;
      }
    }
    return first;
  }

  /**
   * Best-effort P1/P2 from the latest COMPLETED stream summary for public UI while the
   * pipeline runs. Does not apply {@link resolveForRoom} trust gates.
   */
  async previewStreamDerivedScoresForRoom(
    matchRoomId: string,
  ): Promise<VodAuthoritativeScores | null> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: {
        player1Side: true,
        player2Side: true,
        match: { select: { player1Id: true, player2Id: true } },
      },
    });
    if (!room) return null;

    const streams = await this.prisma.matchStream.findMany({
      where: { matchRoomId, contentAnalysisStatus: 'COMPLETED' },
      select: { contentAnalysisSummary: true },
      orderBy: { contentAnalysisAt: 'desc' },
      take: 1,
    });
    const summary = streams[0]?.contentAnalysisSummary as StreamSummary | null;
    if (!summary || typeof summary !== 'object') return null;

    const p1 = asNumber(summary.resolvedPlayer1Score);
    const p2 = asNumber(summary.resolvedPlayer2Score);
    if (p1 != null && p2 != null) {
      return { player1Score: p1, player2Score: p2 };
    }

    const fh = asNumber(summary.finalHomeScore);
    const fa = asNumber(summary.finalAwayScore);
    if (fh == null || fa == null) return null;

    const mapped = vodBroadcastToPlayerScores(
      fh,
      fa,
      room.match.player1Id,
      room.match.player2Id,
      room.player1Side,
      room.player2Side,
    );
    return mapped ?? null;
  }
}
