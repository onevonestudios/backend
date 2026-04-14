import { Injectable } from '@nestjs/common';
import sharp from 'sharp';
import { ConfigService } from '../config/config.service';

/** 1080p-style HUD swatches near top-centre score (best-effort; validate on real captures). */
const HUD_HOME_SWATCH = { left: 450, top: 44, width: 22, height: 22 };
const HUD_AWAY_SWATCH = { left: 610, top: 44, width: 22, height: 22 };

const REFERENCE_WIDTH = 1920;
const REFERENCE_HEIGHT = 1080;

export type KitColorSideInference = 'P1_HOME' | 'P1_AWAY' | null;

export function hexToRgb(hex: string | null | undefined): [number, number, number] | null {
  if (!hex || typeof hex !== 'string') return null;
  const h = hex.trim().replace(/^#/, '');
  if (h.length === 3) {
    const r = parseInt(h[0]! + h[0]!, 16);
    const g = parseInt(h[1]! + h[1]!, 16);
    const b = parseInt(h[2]! + h[2]!, 16);
    if ([r, g, b].some((n) => Number.isNaN(n))) return null;
    return [r, g, b];
  }
  if (h.length === 6) {
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    if ([r, g, b].some((n) => Number.isNaN(n))) return null;
    return [r, g, b];
  }
  return null;
}

export function colorDistanceRgb(
  a: [number, number, number],
  b: [number, number, number],
): number {
  return Math.sqrt(
    (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2,
  );
}

function meanRgbFromStats(channels: [
  { mean: number },
  { mean: number },
  { mean: number },
]): [number, number, number] {
  return [
    Math.round(channels[0].mean),
    Math.round(channels[1].mean),
    Math.round(channels[2].mean),
  ];
}

export interface KitColorRoomContext {
  player1KitColor: string | null | undefined;
  player2KitColor: string | null | undefined;
  declaredPlayer1Side: string | null | undefined;
}

export interface FrameKitInference {
  player1Side: 'HOME' | 'AWAY';
  confidence: number;
  homeRgb: [number, number, number];
  awayRgb: [number, number, number];
}

@Injectable()
export class TeamColorAgentService {
  constructor(private readonly configService: ConfigService) {}

  /**
   * Best-effort kit vs HUD swatch match. Disabled via env returns only flags.
   * Does not mutate the database.
   */
  async summarizeForRoomFrames(
    room: KitColorRoomContext,
    frames: Array<Buffer | null | undefined>,
  ): Promise<Record<string, unknown>> {
    const enabled = this.configService.get('TEAM_COLOR_AGENT_ENABLED');
    const minRiskConf = this.configService.get(
      'TEAM_COLOR_AGENT_MIN_CONFIDENCE',
    );

    if (!enabled) {
      return {
        kitColorAgentEnabled: false,
        kitColorSideInference: null,
        kitColorMatchConfidence: null,
        kitColorDeclaredSidesMatch: null,
        kitColorMeetsRiskThreshold: false,
        kitColorHomeRgb: null,
        kitColorAwayRgb: null,
        kitColorAgentNotes: null,
      };
    }

    const p1 = hexToRgb(room.player1KitColor ?? undefined);
    const p2 = hexToRgb(room.player2KitColor ?? undefined);
    if (!p1 || !p2) {
      return {
        kitColorAgentEnabled: true,
        kitColorSideInference: null,
        kitColorMatchConfidence: null,
        kitColorDeclaredSidesMatch: null,
        kitColorMeetsRiskThreshold: false,
        kitColorHomeRgb: null,
        kitColorAwayRgb: null,
        kitColorAgentNotes: 'missing_kit_hex',
      };
    }

    const minSep = this.configService.get(
      'TEAM_COLOR_AGENT_MIN_CHANNEL_SEPARATION',
    );
    const inferences: FrameKitInference[] = [];
    for (const raw of frames) {
      if (!raw) continue;
      const inf = await this.inferFromFrame(raw, p1, p2, minSep);
      if (inf) inferences.push(inf);
    }

    if (inferences.length === 0) {
      return {
        kitColorAgentEnabled: true,
        kitColorSideInference: null,
        kitColorMatchConfidence: null,
        kitColorDeclaredSidesMatch: null,
        kitColorMeetsRiskThreshold: false,
        kitColorHomeRgb: null,
        kitColorAwayRgb: null,
        kitColorAgentNotes: 'no_frame_inference',
      };
    }

    const p1HomeVotes = inferences.filter((i) => i.player1Side === 'HOME').length;
    const p1AwayVotes = inferences.length - p1HomeVotes;
    const consensusSide: 'HOME' | 'AWAY' =
      p1HomeVotes >= p1AwayVotes ? 'HOME' : 'AWAY';
    const agreeCount = Math.max(p1HomeVotes, p1AwayVotes);
    const confBase = agreeCount / inferences.length;
    const avgConf =
      inferences.reduce((s, i) => s + i.confidence, 0) / inferences.length;
    const confidence = Math.min(1, 0.5 * confBase + 0.5 * avgConf);

    const last = inferences[inferences.length - 1]!;
    const declared = room.declaredPlayer1Side;
    const declaredSidesMatch =
      declared === 'HOME' || declared === 'AWAY'
        ? consensusSide === declared
        : null;

    const sideInference: KitColorSideInference =
      consensusSide === 'HOME' ? 'P1_HOME' : 'P1_AWAY';

    const kitColorMeetsRiskThreshold = confidence >= minRiskConf;

    return {
      kitColorAgentEnabled: true,
      kitColorSideInference: sideInference,
      kitColorMatchConfidence: confidence,
      kitColorDeclaredSidesMatch: declaredSidesMatch,
      kitColorMeetsRiskThreshold,
      kitColorHomeRgb: last.homeRgb,
      kitColorAwayRgb: last.awayRgb,
      kitColorAgentNotes: `frames=${inferences.length},votes_p1_home=${p1HomeVotes}`,
    };
  }

  async inferFromFrame(
    frameBuffer: Buffer,
    player1Rgb: [number, number, number],
    player2Rgb: [number, number, number],
    minSwatchSeparation: number,
  ): Promise<FrameKitInference | null> {
    let scaled: Buffer;
    try {
      scaled = await sharp(frameBuffer)
        .resize(REFERENCE_WIDTH, REFERENCE_HEIGHT, {
          fit: 'cover',
          position: 'centre',
        })
        .toBuffer();
    } catch {
      return null;
    }

    try {
      const homeStats = await sharp(scaled)
        .extract(HUD_HOME_SWATCH)
        .stats();
      const awayStats = await sharp(scaled)
        .extract(HUD_AWAY_SWATCH)
        .stats();
      const homeRgb = meanRgbFromStats(homeStats.channels as never);
      const awayRgb = meanRgbFromStats(awayStats.channels as never);

      const swatchSep = colorDistanceRgb(homeRgb, awayRgb);
      if (swatchSep < minSwatchSeparation) {
        return null;
      }

      const dP1Home = colorDistanceRgb(player1Rgb, homeRgb);
      const dP1Away = colorDistanceRgb(player1Rgb, awayRgb);
      const dP2Home = colorDistanceRgb(player2Rgb, homeRgb);
      const dP2Away = colorDistanceRgb(player2Rgb, awayRgb);

      const p1CloserHome = dP1Home < dP1Away;
      const p2CloserAway = dP2Away < dP2Home;
      const p1CloserAway = dP1Away < dP1Home;
      const p2CloserHome = dP2Home < dP2Away;

      let player1Side: 'HOME' | 'AWAY';
      let confidence: number;

      if (p1CloserHome && p2CloserAway) {
        player1Side = 'HOME';
        const margin =
          dP1Away - dP1Home + (dP2Home - dP2Away);
        confidence = Math.min(1, margin / 200);
      } else if (p1CloserAway && p2CloserHome) {
        player1Side = 'AWAY';
        const margin =
          dP1Home - dP1Away + (dP2Away - dP2Home);
        confidence = Math.min(1, margin / 200);
      } else {
        const bestP1 = Math.min(dP1Home, dP1Away);
        const inferredHome =
          dP1Home <= dP1Away ? ('HOME' as const) : ('AWAY' as const);
        player1Side = inferredHome === 'HOME' ? 'HOME' : 'AWAY';
        const second = Math.max(dP1Home, dP1Away);
        confidence = Math.min(1, (second - bestP1) / 120);
      }

      return {
        player1Side,
        confidence: Math.max(0, confidence),
        homeRgb,
        awayRgb,
      };
    } catch {
      return null;
    }
  }
}
