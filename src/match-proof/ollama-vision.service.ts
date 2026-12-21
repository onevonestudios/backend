import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import { Ollama } from 'ollama';
import sharp from 'sharp';
import { ConfigService } from '../config/config.service';
import type { VisionFrameContext, VisionFrameScoreRead } from './vod-score-vision.service';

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

@Injectable()
export class OllamaVisionService {
  private readonly logger = new Logger(OllamaVisionService.name);
  private readonly ollama: Ollama | null;
  private readonly model: string;

  constructor(private readonly configService: ConfigService) {
    const baseUrl = this.configService.get('VOD_SCORE_OLLAMA_BASE_URL');
    this.model = this.configService.get('VOD_SCORE_OLLAMA_MODEL');

    const url = typeof baseUrl === 'string' ? baseUrl.trim() : '';
    this.ollama = url ? new Ollama({ host: url }) : null;
  }

  isConfigured(): boolean {
    return this.ollama !== null;
  }

  // Private recordings never use provider fallback, SDK redirects or environment
  // proxies. Provision the loopback daemon offline (OLLAMA_NO_CLOUD=1).
  async reviewPrivateFrames(prompt: string, frames: Buffer[]) {
    const url = new URL(this.configService.get('VOD_SCORE_OLLAMA_BASE_URL'));
    if (
      !this.configService.get('VOD_SCORE_AGENT_ENABLED') ||
      !['auto', 'ollama'].includes(this.configService.get('VOD_SCORE_AGENT_PROVIDER')) ||
      !['http://localhost:11434/', 'http://127.0.0.1:11434/'].includes(url.href) ||
      !/^[\w.-]+(:[\w.-]+)?$/.test(this.model) || /cloud/i.test(this.model)
    ) throw new Error('LOCAL_VISION_REQUIRED');

    const { data } = await axios.post<{ message: { content: string } }>(
      'http://127.0.0.1:11434/api/chat',
      {
        model: this.model,
        stream: false,
        format: 'json',
        options: { temperature: 0, num_predict: 1800 },
        messages: [{ role: 'user', content: prompt, images: frames.map(f => f.toString('base64')) }],
      },
      {
        adapter: 'http', proxy: false, maxRedirects: 0,
        signal: AbortSignal.timeout(90000), maxContentLength: 65536, maxBodyLength: 24000000,
      },
    );
    return JSON.parse(data.message.content) as unknown;
  }

  async reviewMobileFrames(prompt: string, images: string[]) {
    if (!this.ollama) throw new Error('VISION_UNAVAILABLE');
    const response = await this.ollama.chat({
      model: this.model,
      format: 'json',
      options: { temperature: 0 },
      messages: [{ role: 'user', content: prompt, images }],
    });
    return { model: response.model, raw: response.message.content };
  }

  /**
   * Quick local brightness/variance check — same logic as VodScoreVisionService
   * to skip the Ollama call for black transitions or flat loading screens.
   */
  async hudLikelyPresent(frameBuffer: Buffer): Promise<boolean> {
    try {
      const stats = await sharp(frameBuffer)
        .resize(320, 30, { fit: 'fill' })
        .stats();

      const allFlat = stats.channels.every((ch) => ch.stdev < 14);
      const noHighlights = stats.channels.every((ch) => ch.max < 140);

      if (allFlat || noHighlights) {
        return false;
      }
      return true;
    } catch {
      return true;
    }
  }

  async readScoreFromFrame(
    frameBuffer: Buffer,
    context?: VisionFrameContext,
  ): Promise<VisionFrameScoreRead | null> {
    if (!this.ollama) {
      return null;
    }

    const crops = await this.buildVisionCrops(frameBuffer);
    const retries = this.configService.get('VOD_SCORE_AGENT_RETRY_COUNT');

    try {
      return await this.withRetries(
        async () => this.requestVisionRead(crops, context),
        retries,
      );
    } catch (error) {
      if (this.isModelNotFoundError(error)) {
        this.logger.error(
          `Ollama model "${this.model}" is not available (404). ` +
            `Pull it first: ollama pull ${this.model}`,
        );
        return null;
      }
      throw error;
    }
  }

  private async requestVisionRead(
    crops: VisionCrop[],
    context?: VisionFrameContext,
  ): Promise<VisionFrameScoreRead | null> {
    if (!this.ollama) {
      return null;
    }

    const images = crops.map((crop) => crop.buffer.toString('base64'));

    // JSON schema format enables llama.cpp grammar-based constrained decoding:
    // every token is forced to match this schema, so the model cannot output
    // wrong keys or loop on special tokens regardless of prompt adherence.
    const jsonSchema = {
      type: 'object',
      properties: {
        found: { type: 'boolean' },
        homeScore: { type: 'integer' },
        awayScore: { type: 'integer' },
        fullTimeBanner: { type: 'boolean' },
        confidence: { type: 'number' },
        notes: { type: 'string' },
      },
      required: ['found'],
    };

    const response = await this.ollama.chat({
      model: this.model,
      format: jsonSchema,
      options: {
        num_predict: 300,
        repeat_penalty: 1.15,
        // <|im_end|> / <|endoftext|> are safe end-of-sequence stops.
        // <|im_start|> is NOT safe — Qwen embeds it mid-generation as a
        // reasoning separator; including it caused premature cutoff.
        stop: ['<|im_end|>', '<|endoftext|>'],
      },
      messages: [
        {
          role: 'system',
          content: SCORE_READER_SYSTEM_PROMPT,
        },
        {
          role: 'user',
          content: `${this.buildUserPrompt(context, crops)}\n\nCross-check the crops and return only JSON.`,
          images,
        },
      ],
    });

    const rawText = response.message.content.trim();

    this.logger.log('Ollama VOD score response:', {
      offsetSec: context?.offsetSec ?? null,
      isPostMatch: context?.isPostMatch ?? null,
      model: this.model,
      content: rawText,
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
      this.logger.debug(`Ollama score read rejected: ${rawText}`);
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
        .jpeg({ quality: 84 })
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
      this.logger.debug(`Ollama response JSON parse failed: ${rawText}`);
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

  private isModelNotFoundError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }
    const candidate = error as { status?: unknown; message?: unknown };
    if (candidate.status === 404) {
      return true;
    }
    const message =
      typeof candidate.message === 'string'
        ? candidate.message.toLowerCase()
        : '';
    return (
      message.includes('not found') ||
      message.includes('no such file') ||
      message.includes('model') && message.includes('404')
    );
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

    // Never retry model-not-found — pulling the model is the only fix
    if (this.isModelNotFoundError(error)) {
      return false;
    }

    if (status !== null && status >= 500) {
      return true;
    }

    const message =
      typeof candidate.message === 'string'
        ? candidate.message.toLowerCase()
        : '';

    return (
      message.includes('timeout') ||
      message.includes('temporar') ||
      message.includes('network') ||
      message.includes('connect')
    );
  }
}
