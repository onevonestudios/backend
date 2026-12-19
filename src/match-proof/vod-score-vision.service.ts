import { Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import sharp from 'sharp';
import { ConfigService } from '../config/config.service';
import { OllamaVisionService } from './ollama-vision.service';
import { mobilePrompt, mobileRead } from './mobile-vod.util';

const REFERENCE_WIDTH = 1920;
const REFERENCE_HEIGHT = 1080;

const SCORE_READER_SYSTEM_PROMPT = `You are a sports broadcast score reader. Your only job is to extract the scoreboard from football/soccer match HUD overlays.

You will receive cropped images from the same video frame targeting the regions where a scoreboard typically appears:
- top_scoreboard_band: full-width top strip
- top_left_hud: zoomed into the top-left corner
- top_center_hud: zoomed into the top-center area
- bottom_full_time_banner: zoomed into the lower-center where a Full Time banner appears

Look for a scoreboard showing:
- Team name or badge on the left (HOME team)
- A score in the format "X - Y" or "X : Y" in the center
- Team name or badge on the right (AWAY team)
- Possibly a match clock, half indicator, or "FT" / "Full Time" banner

Rules:
- The LEFT number is ALWAYS the home team score
- The RIGHT number is ALWAYS the away team score
- Ignore replays, celebrations, menus, loading screens, crowd graphics, or commentary overlays
- If the digits are not clearly readable, return false instead of guessing
- Do not infer a score from team abbreviations alone
- A stoppage-time clock like 90:32 or 92:41 is not the score

Also check if a "Full Time", "FT", "HT", or "Half Time" banner is prominently displayed.

Respond ONLY with valid JSON, no markdown, no explanation:
{"found":true,"homeScore":2,"awayScore":1,"fullTimeBanner":true,"confidence":0.95,"notes":"Clear FT banner, score 2-1"}

OR if no scoreboard found:
{"found":false}`;

type VisionModelFoundPayload = {
  found: true;
  homeScore: number;
  awayScore: number;
  fullTimeBanner?: boolean;
  confidence?: number;
  notes?: string;
};

type VisionModelMissPayload = {
  found: false;
};

type VisionModelPayload = VisionModelFoundPayload | VisionModelMissPayload;

export type VisionFrameContext = {
  offsetSec?: number;
  isPostMatch?: boolean;
};

type VisionCrop = {
  label: string;
  buffer: Buffer;
};

type CropRegion = {
  label: string;
  left: number;
  top: number;
  width: number;
  height: number;
  resizeWidth: number;
};

const VISION_CROP_REGIONS: CropRegion[] = [
  {
    label: 'top_scoreboard_band',
    left: 0,
    top: 0,
    width: 1920,
    height: 260,
    resizeWidth: 1920,
  },
  {
    label: 'top_left_hud',
    left: 0,
    top: 0,
    width: 460,
    height: 160,
    resizeWidth: 1600,
  },
  {
    label: 'top_center_hud',
    left: 700,
    top: 50,
    width: 560,
    height: 180,
    resizeWidth: 1500,
  },
  {
    label: 'bottom_full_time_banner',
    left: 460,
    top: 700,
    width: 1000,
    height: 320,
    resizeWidth: 1800,
  },
];

export interface VisionFrameScoreRead {
  homeScore: number;
  awayScore: number;
  fullTimeBanner: boolean;
  confidence: number;
  notes: string | null;
}

@Injectable()
export class VodScoreVisionService {
  private readonly logger = new Logger(VodScoreVisionService.name);
  private readonly anthropic: Anthropic | null;

  constructor(
    private readonly configService: ConfigService,
    private readonly ollamaVisionService: OllamaVisionService,
  ) {
    const apiKeyValue = this.configService.get('ANTHROPIC_API_KEY');
    const apiKey = typeof apiKeyValue === 'string' ? apiKeyValue.trim() : '';
    this.anthropic = apiKey ? new Anthropic({ apiKey }) : null;
  }

  /**
   * Resolves the active vision sub-provider based on VOD_SCORE_AGENT_PROVIDER
   * and which clients are actually configured.
   *   ollama     → Ollama (regardless of Anthropic key)
   *   anthropic  → Anthropic (regardless of Ollama)
   *   auto       → Anthropic if key present, else Ollama if configured, else none
   */
  private resolveVisionProvider(): 'anthropic' | 'ollama' | 'none' {
    const provider = this.configService.get('VOD_SCORE_AGENT_PROVIDER');

    if (provider === 'ollama') {
      return this.ollamaVisionService.isConfigured() ? 'ollama' : 'none';
    }

    if (provider === 'anthropic') {
      return this.anthropic !== null ? 'anthropic' : 'none';
    }

    // auto / ocr
    if (this.anthropic !== null) {
      return 'anthropic';
    }
    if (this.ollamaVisionService.isConfigured()) {
      return 'ollama';
    }
    return 'none';
  }

  isConfigured(): boolean {
    return this.resolveVisionProvider() !== 'none';
  }

  /** Keep the whole mobile screen so touch controls and the result panel survive cropping. */
  async reviewMobileFrames(frames: Buffer[], offsets: number[], kits: string[]) {
    const provider = this.resolveVisionProvider();
    if (!this.configService.get('VOD_SCORE_AGENT_ENABLED') ||
        this.configService.get('VOD_SCORE_AGENT_PROVIDER') === 'ocr' || provider === 'none') {
      throw new Error('VISION_UNAVAILABLE');
    }
    const prompt = mobilePrompt(offsets, kits);
    const images = await Promise.all(frames.map(async frame =>
      (await sharp(frame).resize({ width: 1280, withoutEnlargement: true }).jpeg().toBuffer()).toString('base64'),
    ));
    const { model, raw } = await this.withRetries(async () => {
      if (provider === 'ollama') return this.ollamaVisionService.reviewMobileFrames(prompt, images);
      const result = await this.anthropic!.messages.create({
        model: this.configService.get('VOD_SCORE_AGENT_ANTHROPIC_MODEL'),
        max_tokens: 1500,
        messages: [{ role: 'user', content: [
          { type: 'text', text: prompt },
          ...images.map(data => ({
            type: 'image' as const,
            source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data },
          })),
        ] }],
      });
      return { model: result.model, raw: result.content.map(b => b.type === 'text' ? b.text : '').join('') };
    }, this.configService.get('VOD_SCORE_AGENT_RETRY_COUNT'));
    const parsed = mobileRead.safeParse(this.parseJsonObject(raw));
    if (!parsed.success) throw new Error('INVALID_VISION_RESPONSE');
    return { model, read: parsed.data };
  }

  /**
   * Quick local check — returns false when the frame is obviously not a
   * gameplay screen (black transition, uniform loading screen, etc.) so we can
   * skip the vision API call entirely for zero cost.
   *
   * Delegates to OllamaVisionService when Ollama is the resolved provider
   * (the logic is identical; delegating keeps both services in sync).
   */
  async hudLikelyPresent(frameBuffer: Buffer): Promise<boolean> {
    if (this.resolveVisionProvider() === 'ollama') {
      return this.ollamaVisionService.hudLikelyPresent(frameBuffer);
    }
    try {
      // Squish just the top HUD band to a tiny thumbnail (fast, no seek)
      const stats = await sharp(frameBuffer)
        .resize(320, 30, { fit: 'fill' })
        .stats();

      // All channels nearly flat → loading screen / black transition
      const allFlat = stats.channels.every((ch) => ch.stdev < 14);
      // No channel has any bright pixels → no white HUD digits possible
      const noHighlights = stats.channels.every((ch) => ch.max < 140);

      if (allFlat || noHighlights) {
        return false;
      }
      return true;
    } catch {
      return true; // on error, default to sending (never silently skip a real frame)
    }
  }

  async readScoreFromFrame(
    frameBuffer: Buffer,
    context?: VisionFrameContext,
  ): Promise<VisionFrameScoreRead | null> {
    const provider = this.resolveVisionProvider();

    if (provider === 'ollama') {
      return this.ollamaVisionService.readScoreFromFrame(frameBuffer, context);
    }

    if (provider !== 'anthropic' || !this.anthropic) {
      return null;
    }

    const crops = await this.buildVisionCrops(frameBuffer);
    const retries = this.configService.get('VOD_SCORE_AGENT_RETRY_COUNT');

    return this.withRetries(
      async () => this.requestVisionRead(crops, context),
      retries,
    );
  }

  private async requestVisionRead(
    crops: VisionCrop[],
    context?: VisionFrameContext,
  ): Promise<VisionFrameScoreRead | null> {
    if (!this.anthropic) {
      return null;
    }

    const content: Anthropic.Messages.MessageParam['content'] = [
      {
        type: 'text',
        text: this.buildUserPrompt(context, crops),
      },
      ...crops.map((crop) => ({
        type: 'image' as const,
        source: {
          type: 'base64' as const,
          media_type: 'image/jpeg' as const,
          data: crop.buffer.toString('base64'),
        },
      })),
      {
        type: 'text',
        text: 'Cross-check the crops and return only JSON.',
      },
    ];

    const response = await this.anthropic.messages.create({
      model: this.configService.get('VOD_SCORE_AGENT_ANTHROPIC_MODEL'),
      max_tokens: 150,
      system: SCORE_READER_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content,
        },
      ],
    });

    const rawText = response.content
      .filter((block) => block.type === 'text')
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n')
      .trim();
    console.log('Anthropic VOD score response:', {
      offsetSec: context?.offsetSec ?? null,
      isPostMatch: context?.isPostMatch ?? null,
      stopReason: response.stop_reason,
      usage: response.usage,
      content: response.content,
    });

    const parsed = this.parseModelPayload(rawText);
    if (!parsed || !parsed.found) {
      return null;
    }

    if (
      !Number.isInteger(parsed.homeScore) ||
      !Number.isInteger(parsed.awayScore) ||
      parsed.homeScore < 0 ||
      parsed.awayScore < 0
    ) {
      this.logger.debug(`Vision score read rejected: ${rawText}`);
      return null;
    }

    return {
      homeScore: parsed.homeScore,
      awayScore: parsed.awayScore,
      fullTimeBanner: parsed.fullTimeBanner === true,
      confidence: this.clampConfidence(parsed.confidence),
      notes:
        typeof parsed.notes === 'string' && parsed.notes.trim().length > 0
          ? parsed.notes.trim()
          : null,
    };
  }

  private buildUserPrompt(
    context: VisionFrameContext | undefined,
    crops: VisionCrop[],
  ): string {
    const phase = context?.isPostMatch ? 'post-match' : 'in-match';
    const labels = crops
      .map((crop, index) => `${index + 1}. ${crop.label}`)
      .join('\n');
    return `These images are all from the same ${phase} VOD frame at offset ${context?.offsetSec ?? 'unknown'} seconds.

Image order:
${labels}

Use the zoomed crops to read the scoreboard digits. If there is no single clear score across the crops, return {"found": false}.`;
  }

  private async buildVisionCrops(frameBuffer: Buffer): Promise<VisionCrop[]> {
    const scaled = await sharp(frameBuffer)
      .resize(REFERENCE_WIDTH, REFERENCE_HEIGHT, {
        fit: 'cover',
        position: 'centre',
        withoutEnlargement: false,
      })
      .toBuffer();

    // Send only the targeted crops — no full-frame context image.
    // The four crops together cover every HUD region; the full frame adds
    // ~2 500–4 000 redundant tokens (the single largest cost per call) without
    // providing any detail the crops don't already contain.
    const crops: VisionCrop[] = [];

    for (const region of VISION_CROP_REGIONS) {
      const crop = await sharp(scaled)
        .extract({
          left: region.left,
          top: region.top,
          width: region.width,
          height: region.height,
        })
        .resize({
          width: region.resizeWidth,
          withoutEnlargement: false,
        })
        .sharpen()
        .jpeg({ quality: 84 }) // was 92 — still sharp enough to read digits
        .toBuffer();

      crops.push({
        label: region.label,
        buffer: crop,
      });
    }

    return crops;
  }

  private parseModelPayload(rawText: string): VisionModelPayload | null {
    if (!rawText) {
      return null;
    }

    const normalized = rawText
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();

    try {
      const parsed = this.parseJsonObject(normalized);
      if (!parsed || typeof parsed !== 'object' || !('found' in parsed)) {
        return null;
      }

      const found = (parsed as { found: unknown }).found;
      if (found === false) {
        return { found: false };
      }

      if (found !== true) {
        return null;
      }

      const payload = parsed as Record<string, unknown>;
      return {
        found: true,
        homeScore:
          typeof payload.homeScore === 'number' ? payload.homeScore : NaN,
        awayScore:
          typeof payload.awayScore === 'number' ? payload.awayScore : NaN,
        fullTimeBanner:
          typeof payload.fullTimeBanner === 'boolean'
            ? payload.fullTimeBanner
            : false,
        confidence:
          typeof payload.confidence === 'number'
            ? payload.confidence
            : undefined,
        notes: typeof payload.notes === 'string' ? payload.notes : undefined,
      };
    } catch {
      this.logger.debug(`Vision response JSON parse failed: ${rawText}`);
      return null;
    }
  }

  private parseJsonObject(rawText: string): unknown {
    try {
      return JSON.parse(rawText);
    } catch {
      const start = rawText.indexOf('{');
      const end = rawText.lastIndexOf('}');
      if (start >= 0 && end > start) {
        return JSON.parse(rawText.slice(start, end + 1));
      }
      throw new Error('No JSON object found in response');
    }
  }

  private clampConfidence(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return 0.7;
    }
    return Math.max(0, Math.min(1, value));
  }

  private async withRetries<T>(
    task: () => Promise<T>,
    retryCount: number,
  ): Promise<T> {
    let attempt = 0;
    let lastError: unknown;

    while (attempt <= retryCount) {
      try {
        return await task();
      } catch (error) {
        lastError = error;
        if (!this.shouldRetry(error) || attempt === retryCount) {
          throw error;
        }
        const delayMs = Math.min(4000, 500 * 2 ** attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      attempt += 1;
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private shouldRetry(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }

    const candidate = error as {
      status?: unknown;
      message?: unknown;
    };
    const status =
      typeof candidate.status === 'number' ? candidate.status : null;
    if (status === 429) {
      return true;
    }

    if (status !== null && status >= 500) {
      return true;
    }

    const message =
      typeof candidate.message === 'string'
        ? candidate.message.toLowerCase()
        : '';

    return (
      message.includes('rate limit') ||
      message.includes('timeout') ||
      message.includes('temporar') ||
      message.includes('overloaded') ||
      message.includes('network')
    );
  }
}
