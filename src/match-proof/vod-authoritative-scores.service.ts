import { Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { ResultStatus, StreamPlatform } from '@prisma/client';
import { vodBroadcastToPlayerScores } from './vod-gaming-identity.util';
import { mobileEvidence, reportConflict } from './mobile-vod.util';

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

  /**
   * When true, system auto-confirmation (risk AUTO_APPROVE, soft-flag override, soft-flag expiry)
   * must not use live scores alone — {@link resolveForRoom} must return scores (VOD/OCR passed
   * trust gates including confidence). Otherwise the match should stay unconfirmed and admin
   * review should handle it.
   */
  async requiresAuthoritativeVodScoresForSystemConfirmation(
    matchRoomId: string,
  ): Promise<boolean> {
    if (!this.configService.get('VOD_ANALYSIS_ENABLED')) {
      return false;
    }

    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: {
        match: { select: { result: { select: { status: true } } } },
      },
    });

    if (room?.match?.result?.status === ResultStatus.DISPUTED) {
      return true;
    }

    const n = await this.prisma.matchStream.count({
      where: {
        matchRoomId,
        platform: { in: [StreamPlatform.TWITCH, StreamPlatform.YOUTUBE] },
      },
    });
    return n > 0;
  }

  async resolveForRoom(
    matchRoomId: string,
    opts: { disputeContext?: boolean } = {},
  ): Promise<VodAuthoritativeScores | null> {
    const room = await this.prisma.matchRoom.findUnique({
      where: { id: matchRoomId },
      select: {
        mobileStreamEvidence: true,
        player1ConfirmedP1Score: true,
        player1ConfirmedP2Score: true,
        player2ConfirmedP1Score: true,
        player2ConfirmedP2Score: true,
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
      select: { contentAnalysisSummary: true, playerId: true, platform: true, streamId: true },
    });
    if (streams.length === 0) return null;

    if (room.mobileStreamEvidence != null) {
      // Never use console home/away assumptions, relaxed dispute thresholds or
      // an earlier successful run when newer footage is unavailable.
      const evidence = mobileEvidence.safeParse(room.mobileStreamEvidence);
      if (!evidence.success || evidence.data.gaps.length) return null;
      const job = await this.prisma.vodAnalysisJob.findUnique({ where: { matchRoomId } });
      if (job?.status !== 'COMPLETED') return null;
      let candidate: VodAuthoritativeScores | null = null;
      for (const binding of evidence.data.streams) {
        const matches = streams.filter(s => s.playerId === binding.playerId && s.platform === binding.platform);
        if (matches.length !== 1) return null;
        const summary = matches[0].contentAnalysisSummary as StreamSummary | null;
        if (!summary?.mobilePilot || summary.validity !== 'VALID' ||
            summary.archiveId !== matches[0].streamId || summary.dualStreamDivergent) return null;
        const player1Score = asNumber(summary.resolvedPlayer1Score);
        const player2Score = asNumber(summary.resolvedPlayer2Score);
        if (player1Score == null || player2Score == null ||
            (candidate && (candidate.player1Score !== player1Score || candidate.player2Score !== player2Score))) return null;
        candidate = { player1Score, player2Score };
      }
      return candidate && !reportConflict(room, candidate) ? candidate : null;
    }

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
      return this.resolveFromAgentScores(streams, player1Id, player2Id, room, opts);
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
    opts: { disputeContext?: boolean } = {},
  ): VodAuthoritativeScores | null {
    const minConf = this.configService.get('VOD_SCORE_AGENT_MIN_CONFIDENCE');
    // In dispute context we accept a slightly lower bar since the VOD is the tiebreaker
    const effectiveMinConf = opts.disputeContext ? Math.max(0.45, minConf - 0.15) : minConf;
    const agentCandidates: VodAuthoritativeScores[] = [];

    for (const row of streams) {
      const summary = row.contentAnalysisSummary as StreamSummary | null;
      if (!summary || typeof summary !== 'object') continue;
      if (summary.dualStreamDivergent === true) return null;

      const agentHome = asNumber(summary.agentFinalHomeScore);
      const agentAway = asNumber(summary.agentFinalAwayScore);
      const agentConf = asNumber(summary.agentConfidence);
      const agentReliable = summary.agentReliableForSelection === true;
      const agentSource = typeof summary.agentSource === 'string' ? summary.agentSource : null;

      if (agentHome == null || agentAway == null) continue;
      if (agentConf == null || agentConf < effectiveMinConf) continue;

      // A FT-banner or post-match detection is authoritative even when the full
      // reliability gate (count >= 2, dominantShare >= 0.5) wasn't met — a single
      // clear FT scoreboard frame is strong evidence.
      const strongSourceOverride =
        !agentReliable &&
        agentConf >= 0.60 &&
        (agentSource === 'FULL_TIME_BANNER' || agentSource === 'POST_MATCH_SCREEN');

      // In dispute context any reasonably confident result acts as the tiebreaker.
      const disputeOverride = !agentReliable && opts.disputeContext && agentConf >= 0.55;

      if (!agentReliable && !strongSourceOverride && !disputeOverride) continue;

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
        mobileStreamEvidence: true,
        player1Side: true,
        player2Side: true,
        match: { select: { player1Id: true, player2Id: true } },
      },
    });
    if (!room || room.mobileStreamEvidence != null) return null;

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
