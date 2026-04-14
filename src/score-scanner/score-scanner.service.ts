import { Injectable, Logger } from '@nestjs/common';
import { createWorker } from 'tesseract.js';
import sharp from 'sharp';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as levenshtein from 'fast-levenshtein';

export type ScanSuccess = {
  player1Score: number;
  player2Score: number;
  player1UsernameMatched?: string;
  player2UsernameMatched?: string;
};
export type ScanFailure = { 
  failureReason: string;
  player1UsernameMatched?: string;
  player2UsernameMatched?: string;
};
export type ScanResult = ScanSuccess | ScanFailure;

/** Reference resolution (EA FC 1080p). */
const REFERENCE_WIDTH = 1920;
const REFERENCE_HEIGHT = 1080;

/** Candidate score regions in 1080p (left, top, width, height). Optional threshold for dark bars. */
const SCORE_REGION_CANDIDATES: Array<{
  left: number;
  top: number;
  width: number;
  height: number;
  threshold?: number;
}> = [
  { left: 12, top: 16, width: 360, height: 96, threshold: 170 }, // Top-left broadcast / in-game HUD (most common)
  { left: 800, top: 115, width: 320, height: 90 }, // Top-center (full-time style bar)
  { left: 480, top: 640, width: 960, height: 280, threshold: 155 }, // Bottom-middle (goal replay / celebration overlay)
  { left: 700, top: 880, width: 520, height: 200, threshold: 160 }, // Bottom strip (FULL-TIME bar)
  { left: 900, top: 50, width: 120, height: 60 }, // Top-right corner HUD
];

const FULL_TIME_LAYOUT_REGION = { left: 560, top: 780, width: 820, height: 240 };
/** Full-width top band so top-left scores (x under ~380) are included; narrow strip missed broadcast HUD. */
const TOP_SCOREBOARD_REGION = { left: 0, top: 0, width: REFERENCE_WIDTH, height: 260 };
const USERNAME_REGION_CANDIDATES = [
  { left: 220, top: 470, width: 620, height: 120 },
  { left: 820, top: 470, width: 620, height: 120 },
  { left: 180, top: 450, width: 1560, height: 180 },
];

const SCALE_TARGET = { width: REFERENCE_WIDTH, height: REFERENCE_HEIGHT };

/** Default threshold for binarization (0–255). */
const OCR_THRESHOLD = 180;

/** Contrast for scan-and-find full-image pass (TV photos, glare). */
const SCAN_FIND_CONTRAST = 2.5;

/** Regex for score in full-text: "1 - 4", "1 4", "1/4", "1v4" etc. Captures two numbers (multi-digit). */
const SCORE_PATTERN = /(\d+)\s*[-vV\/\s]+\s*(\d+)/;

/** Only trust full-image OCR when score appears near one of these cues. */
const SCORE_CONTEXT_PATTERNS = [
  /FULL[\s-]?TIME/i,
  /MATCH\s+FACTS/i,
  /90[:.\s]?00/i,
];

function createQuietWorker() {
  return createWorker('eng', undefined, {
    logger: () => undefined,
  });
}

function looksLikeClockGroups(groups: string[]): boolean {
  if (groups.length < 3) return false;
  const middle = groups.slice(1, -1);
  if (middle.length === 0) return false;
  if (middle.length === 1) {
    const minute = parseInt(middle[0]!, 10);
    return Number.isFinite(minute) && minute >= 0 && minute <= 130;
  }
  if (middle.length >= 2) {
    const minute = parseInt(middle[0]!, 10);
    const second = parseInt(middle[1]!, 10);
    return (
      Number.isFinite(minute) &&
      Number.isFinite(second) &&
      minute >= 0 &&
      minute <= 130 &&
      second >= 0 &&
      second <= 59
    );
  }
  return false;
}

type OcrWord = {
  text?: string;
  confidence?: number;
  bbox?: {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
  };
};

type UsernameMatch = {
  expectedUsername: string;
  matchedText: string;
  confidence: number;
};

@Injectable()
export class ScoreScannerService {
  private readonly logger = new Logger(ScoreScannerService.name);

  /**
   * Extracts the match score from an EA FC screenshot using OCR.
   * Preprocesses the score region (grayscale + threshold) so OCR works on in-game text
   * on busy backgrounds (gradients, shadows, custom fonts).
 * @param imageSource - Absolute path to the screenshot file or an in-memory image buffer.
   * @returns Parsed score in match order (player1, player2) or failure reason.
   */
  async getScoreFromScreenshot(
    imageSource: string | Buffer,
    player1Usernames: string[] = [],
    player2Usernames: string[] = [],
  ): Promise<ScanResult | null> {
    let scaledBuffer: Buffer;
    try {
      let source: string | Buffer;
      if (Buffer.isBuffer(imageSource)) {
        source = imageSource;
      } else {
        const resolvedPath = path.isAbsolute(imageSource) ? imageSource : path.resolve(imageSource);
        try {
          await fs.access(resolvedPath);
        } catch {
          this.logger.warn(`Score scan skipped: file not found at ${resolvedPath}`);
          return null;
        }
        source = resolvedPath;
      }

      scaledBuffer = await sharp(source)
        .resize(SCALE_TARGET.width, SCALE_TARGET.height, {
          fit: 'cover',
          position: 'centre',
          withoutEnlargement: false,
        })
        .toBuffer();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Score scan preprocessing failed: ${message}`);
      return { failureReason: `Image preprocessing failed: ${message}` };
    }

    const accumulatedText: string[] = [];

    let worker;
    let lastFailureReason = 'No valid score in any region';
    try {
      worker = await createQuietWorker();
      await worker.setParameters({
        tessedit_char_whitelist: '0123456789-/',
      });

      for (const region of SCORE_REGION_CANDIDATES) {
        const { left, top, width, height, threshold } = region;
        const thresh = threshold ?? OCR_THRESHOLD;
        let cropBuffer: Buffer;
        try {
          cropBuffer = await sharp(scaledBuffer)
            .extract({ left, top, width, height })
            .greyscale()
            .threshold(thresh)
            .toBuffer();
        } catch {
          continue;
        }

        const { data: { text } } = await worker.recognize(cropBuffer);
        const raw = text?.trim() ?? '';
        if (raw) {
          accumulatedText.push(raw);
        }
        const parsed =
          this.parseScorePatternMatch(raw) ?? this.parseScoreText(raw);
        if (parsed) {
          await worker.terminate();
          return this.verifyUsernames(
            scaledBuffer,
            { player1Score: parsed[0], player2Score: parsed[1] },
            player1Usernames,
            player2Usernames,
            accumulatedText
          );
        }
        lastFailureReason = `OCR could not parse score from text: "${text?.trim() ?? ''}"`;
      }

      await worker.terminate();
      worker = undefined;

      const scanFindResult = await this.scanAndFindScore(
        scaledBuffer,
        accumulatedText,
      );
      if (scanFindResult) {
        if ('failureReason' in scanFindResult) {
          return scanFindResult;
        }
        return this.verifyUsernames(
          scaledBuffer,
          scanFindResult,
          player1Usernames,
          player2Usernames,
          accumulatedText,
        );
      }

      return { failureReason: lastFailureReason };
    } catch (err) {
      if (worker) {
        try {
          await worker.terminate();
        } catch {
          // ignore
        }
      }
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Score scan failed: ${message}`);
      return { failureReason: `OCR error: ${message}` };
    }
  }

  /**
   * Scan-and-find: run OCR on the full image (contrast + sharpen, no fixed crop).
   * Use when fixed regions miss the score (e.g. TV photos, different layouts).
   * Returns a valid score if regex finds "N - N" / "N N" / "N/N" in raw text and it passes validation.
   */
  private async scanAndFindScore(scaledBuffer: Buffer, accumulatedText: string[]): Promise<ScanResult | null> {
    const topLeftResult = await this.scanTopLeftScoreWindow(scaledBuffer, accumulatedText);
    if (topLeftResult) {
      return topLeftResult;
    }

    const topScoreboardResult = await this.scanTopScoreboardWindow(scaledBuffer, accumulatedText);
    if (topScoreboardResult) {
      return topScoreboardResult;
    }

    const focusedFullTimeResult = await this.scanFocusedFullTimeWindow(scaledBuffer, accumulatedText);
    if (focusedFullTimeResult) {
      return focusedFullTimeResult;
    }

    let cleanedBuffer: Buffer;
    try {
      cleanedBuffer = await sharp(scaledBuffer)
        .greyscale()
        .linear(SCAN_FIND_CONTRAST, 128 * (1 - SCAN_FIND_CONTRAST))
        .sharpen()
        .toBuffer();
    } catch {
      return null;
    }

    let worker;
    try {
      worker = await createQuietWorker();
      const { data } = await worker.recognize(cleanedBuffer);
      await worker.terminate();
      worker = undefined;

      const raw = (data.text ?? '').trim();
      if (raw) {
        accumulatedText.push(raw);
        this.logger.debug(`Scan-and-find raw OCR: ${raw.slice(0, 200)}`);
      }

      const anchoredScore = this.findScoreBelowFullTime(data.words ?? []);
      if (anchoredScore) {
        return { player1Score: anchoredScore[0], player2Score: anchoredScore[1] };
      }

      const contextualScore = this.findScoreNearContext(raw);
      if (contextualScore) {
        return { player1Score: contextualScore[0], player2Score: contextualScore[1] };
      }
    } catch (err) {
      if (worker) {
        try {
          await worker.terminate();
        } catch {
          // ignore
        }
      }
    }
    return null;
  }

  /**
   * Compact top-left crop: broadcast and many in-game layouts put the score here (not top-center).
   */
  private async scanTopLeftScoreWindow(
    scaledBuffer: Buffer,
    accumulatedText: string[],
  ): Promise<ScanResult | null> {
    const region = { left: 0, top: 0, width: 520, height: 140 };
    const variants = [
      async () =>
        sharp(scaledBuffer)
          .extract(region)
          .greyscale()
          .threshold(165)
          .toBuffer(),
      async () =>
        sharp(scaledBuffer)
          .extract(region)
          .greyscale()
          .threshold(180)
          .toBuffer(),
      async () =>
        sharp(scaledBuffer)
          .extract(region)
          .greyscale()
          .linear(SCAN_FIND_CONTRAST, 128 * (1 - SCAN_FIND_CONTRAST))
          .sharpen()
          .toBuffer(),
    ];

    for (const createCropBuffer of variants) {
      let cropBuffer: Buffer;
      try {
        cropBuffer = await createCropBuffer();
      } catch {
        continue;
      }

      let worker;
      try {
        worker = await createQuietWorker();
        await worker.setParameters({
          tessedit_char_whitelist: '0123456789-/',
        });
        const { data } = await worker.recognize(cropBuffer);
        await worker.terminate();
        worker = undefined;

        const raw = (data.text ?? '').trim();
        if (raw) {
          accumulatedText.push(raw);
        }

        const parsed =
          this.parseScorePatternMatch(raw) ?? this.parseScoreText(raw);
        if (parsed) {
          return { player1Score: parsed[0], player2Score: parsed[1] };
        }
      } catch {
        if (worker) {
          try {
            await worker.terminate();
          } catch {
            // ignore
          }
        }
      }
    }

    return null;
  }

  /**
   * Some post-match screens keep the score in a top-center scoreboard instead of
   * the lower FULL-TIME banner. This pass targets that layout first.
   */
  private async scanTopScoreboardWindow(scaledBuffer: Buffer, accumulatedText: string[]): Promise<ScanResult | null> {
    const variants = [
      async () =>
        sharp(scaledBuffer)
          .extract(TOP_SCOREBOARD_REGION)
          .greyscale()
          .threshold(160)
          .toBuffer(),
      async () =>
        sharp(scaledBuffer)
          .extract(TOP_SCOREBOARD_REGION)
          .greyscale()
          .linear(SCAN_FIND_CONTRAST, 128 * (1 - SCAN_FIND_CONTRAST))
          .sharpen()
          .toBuffer(),
    ];

    for (const createCropBuffer of variants) {
      let cropBuffer: Buffer;
      try {
        cropBuffer = await createCropBuffer();
      } catch {
        continue;
      }

      let worker;
      try {
        worker = await createQuietWorker();
        const { data } = await worker.recognize(cropBuffer);
        await worker.terminate();
        worker = undefined;

        const raw = (data.text ?? '').trim();
        if (raw) {
          accumulatedText.push(raw);
        }
        if (!this.isTopScoreboardLayoutText(raw)) {
          continue;
        }

        const topOverlayScore =
          this.findScoreInTopOverlayWords(data.words ?? []) ?? this.findScoreInTopOverlayText(raw);
        if (topOverlayScore) {
          return { player1Score: topOverlayScore[0], player2Score: topOverlayScore[1] };
        }
      } catch {
        if (worker) {
          try {
            await worker.terminate();
          } catch {
            // ignore
          }
        }
      }
    }

    return null;
  }

  /**
   * Focus on the bottom-center FULL-TIME overlay first. This is much less noisy
   * than OCRing the entire stadium scene and works well for TV/phone photos.
   */
  private async scanFocusedFullTimeWindow(scaledBuffer: Buffer, accumulatedText: string[]): Promise<ScanResult | null> {
    let cropBuffer: Buffer;
    try {
      cropBuffer = await sharp(scaledBuffer)
        .extract(FULL_TIME_LAYOUT_REGION)
        .greyscale()
        .linear(SCAN_FIND_CONTRAST, 128 * (1 - SCAN_FIND_CONTRAST))
        .sharpen()
        .toBuffer();
    } catch {
      return null;
    }

    let worker;
    try {
      worker = await createQuietWorker();
      const { data } = await worker.recognize(cropBuffer);
      await worker.terminate();
      worker = undefined;

      const raw = (data.text ?? '').trim();
      if (raw) {
        accumulatedText.push(raw);
      }
      const focusedScore = this.findScoreInFocusedWindow(data.words ?? []);
      if (focusedScore) {
        return { player1Score: focusedScore[0], player2Score: focusedScore[1] };
      }

      if (!/FULL[\s-]?TIME/i.test(raw)) {
        return null;
      }

      const anchoredScore = this.findScoreBelowFullTime(data.words ?? []);
      if (anchoredScore) {
        return { player1Score: anchoredScore[0], player2Score: anchoredScore[1] };
      }

      const contextualScore = this.findScoreNearContext(raw, true);
      if (contextualScore) {
        return { player1Score: contextualScore[0], player2Score: contextualScore[1] };
      }
    } catch {
      if (worker) {
        try {
          await worker.terminate();
        } catch {
          // ignore
        }
      }
    }

    return null;
  }

  private findScoreInFocusedWindow(words: OcrWord[]): [number, number] | null {
    const rowWords = words.filter((word) => {
      if (!word.bbox || !word.text?.trim()) {
        return false;
      }

      return word.bbox.y0 >= 40 && word.bbox.y1 <= 180;
    });

    return this.extractScoreFromRowWords(rowWords);
  }

  private findScoreInTopOverlayText(text: string): [number, number] | null {
    const normalized = text.replace(/\r/g, '').trim();
    if (!normalized) {
      return null;
    }

    const lines = normalized
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    for (const line of lines) {
      const compactScore =
        this.parseScorePatternMatch(line) ?? this.parseScoreText(line);
      if (
        compactScore &&
        line.length <= 48 &&
        !/[a-z]{5,}/i.test(line.replace(/[\d\s\-/]/g, ''))
      ) {
        return compactScore;
      }

      const hasScorePattern = SCORE_PATTERN.test(line);
      const uppercaseWordCount = (line.match(/[A-Z]{3,}/g) ?? []).length;
      if (!hasScorePattern || uppercaseWordCount < 2) {
        continue;
      }

      const parsed = this.parseScorePatternMatch(line) ?? this.parseScoreText(line);
      if (parsed) {
        return parsed;
      }
    }

    return null;
  }

  private findScoreInTopOverlayWords(words: OcrWord[]): [number, number] | null {
    const rowWords = words.filter((word) => {
      if (!word.bbox || !word.text?.trim()) {
        return false;
      }

      // Include upper rows (top-left / compact scoreboard) — old y0>=150 missed scores in the top ~140px of the crop.
      return word.bbox.y0 >= 8 && word.bbox.y1 <= 255;
    });

    return this.extractScoreFromRowWords(rowWords);
  }

  private isTopScoreboardLayoutText(text: string): boolean {
    return /REFEREE|FRIENDLY|90[:.\s]?00/i.test(text);
  }

  /**
   * Uses the FULL-TIME banner as an anchor, then reads numeric words directly
   * beneath it to avoid mixing scorer-minute text into the final score.
   */
  private findScoreBelowFullTime(words: OcrWord[]): [number, number] | null {
    const fullTimeWord = words.find((word) => /FULL[\s-]?TIME/i.test(word.text ?? ''));
    const bbox = fullTimeWord?.bbox;
    if (!bbox) {
      return null;
    }

    const centerX = (bbox.x0 + bbox.x1) / 2;
    const nearbyWords = words.filter((word) => {
      if (!word.bbox || !word.text?.trim()) {
        return false;
      }

      const wordCenterX = (word.bbox.x0 + word.bbox.x1) / 2;
      return (
        word.bbox.y0 >= bbox.y1 + 30 &&
        word.bbox.y1 <= bbox.y1 + 170 &&
        wordCenterX >= centerX - 350 &&
        wordCenterX <= centerX + 350
      );
    });

    return this.extractScoreFromRowWords(nearbyWords);
  }

  private extractScoreFromRowWords(words: OcrWord[]): [number, number] | null {
    const sortedWords = words
      .filter((word) => word.bbox && word.text?.trim())
      .sort((a, b) => {
        const aCenterY = ((a.bbox?.y0 ?? 0) + (a.bbox?.y1 ?? 0)) / 2;
        const bCenterY = ((b.bbox?.y0 ?? 0) + (b.bbox?.y1 ?? 0)) / 2;
        return aCenterY - bCenterY;
      });

    const rows: OcrWord[][] = [];
    for (const word of sortedWords) {
      const centerY = ((word.bbox?.y0 ?? 0) + (word.bbox?.y1 ?? 0)) / 2;
      const lastRow = rows[rows.length - 1];
      if (!lastRow) {
        rows.push([word]);
        continue;
      }

      const lastRowCenterY =
        lastRow.reduce((sum, item) => sum + (((item.bbox?.y0 ?? 0) + (item.bbox?.y1 ?? 0)) / 2), 0) / lastRow.length;

      if (Math.abs(centerY - lastRowCenterY) <= 22) {
        lastRow.push(word);
      } else {
        rows.push([word]);
      }
    }

    for (const row of rows) {
      const orderedRow = row.sort((a, b) => (a.bbox?.x0 ?? 0) - (b.bbox?.x0 ?? 0));
      const teamWords = orderedRow.filter((word) => {
        const lettersOnly = (word.text ?? '').replace(/[^a-z]/gi, '');
        return lettersOnly.length >= 2 && word.bbox;
      });
      if (teamWords.length < 2) {
        continue;
      }

      const leftTeam = teamWords[0];
      const rightTeam = teamWords[teamWords.length - 1];
      const scoreMidpoint = ((leftTeam.bbox?.x1 ?? 0) + (rightTeam.bbox?.x0 ?? 0)) / 2;
      const scoreCandidates = orderedRow
        .map((word) => {
          const digitText = this.extractDigitText(word.text ?? '');
          const value = digitText === null ? null : parseInt(digitText, 10);
          return value === null || !word.bbox
            ? null
            : {
                digitText,
                value,
                x0: word.bbox.x0,
                width: word.bbox.x1 - word.bbox.x0,
                confidence: word.confidence ?? 0,
              };
        })
        .filter(
          (
            candidate,
          ): candidate is { digitText: string; value: number; x0: number; width: number; confidence: number } =>
            candidate !== null,
        );

      const betweenTeams = scoreCandidates.filter(
        (candidate) => candidate.x0 > (leftTeam.bbox?.x1 ?? 0) && candidate.x0 < (rightTeam.bbox?.x0 ?? 0),
      );
      const leftSideScores = betweenTeams.filter((candidate) => candidate.x0 < scoreMidpoint);
      const rightSideScores = betweenTeams.filter((candidate) => candidate.x0 >= scoreMidpoint);

      if (leftSideScores.length < 1 || rightSideScores.length < 1) {
        continue;
      }

      const leftMostScore = leftSideScores[0];
      const rightMostScore = rightSideScores[0];

      return [
        this.normalizeMergedEdgeCandidate(leftMostScore, rightMostScore, 'left'),
        this.normalizeMergedEdgeCandidate(rightMostScore, leftMostScore, 'right'),
      ];
    }

    return null;
  }

  private parseNumericWord(text: string): number | null {
    const digitText = this.extractDigitText(text);
    if (!digitText) {
      return null;
    }

    const value = parseInt(digitText, 10);
    if (Number.isNaN(value) || value < 0 || value > 20) {
      return null;
    }

    return value;
  }

  private extractDigitText(text: string): string | null {
    const match = text.match(/\d{1,2}/);
    return match ? match[0] : null;
  }

  private normalizeMergedEdgeCandidate(
    candidate: { digitText: string; value: number; width: number },
    otherCandidate: { width: number },
    side: 'left' | 'right',
  ): number {
    if (candidate.digitText.length === 2 && candidate.width > otherCandidate.width * 1.5) {
      return parseInt(side === 'left' ? candidate.digitText[0] : candidate.digitText[1], 10);
    }

    return candidate.value;
  }

  /**
   * Full-image OCR is noisy, so only trust scores found near context like
   * FULL-TIME / MATCH FACTS / 90:00 instead of the first random number pair.
   */
  private findScoreNearContext(text: string, allowLooseParsing = false): [number, number] | null {
    const normalized = text.replace(/\r/g, '').trim();
    if (!normalized) {
      return null;
    }

    const lines = normalized
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    for (let i = 0; i < lines.length; i += 1) {
      if (!SCORE_CONTEXT_PATTERNS.some((pattern) => pattern.test(lines[i]))) {
        continue;
      }

      const windowLines = lines.slice(Math.max(0, i - 2), Math.min(lines.length, i + 3));

      for (let j = 0; j < windowLines.length; j += 1) {
        const singleLineMatch = this.parseScorePatternMatch(windowLines[j]);
        if (singleLineMatch) {
          return singleLineMatch;
        }

        if (j < windowLines.length - 1) {
          const multiLineMatch = this.parseScorePatternMatch(`${windowLines[j]} ${windowLines[j + 1]}`);
          if (multiLineMatch) {
            return multiLineMatch;
          }
        }

        if (allowLooseParsing) {
          const singleLineParsed = this.parseScoreText(windowLines[j]);
          if (singleLineParsed) {
            return singleLineParsed;
          }

          if (j < windowLines.length - 1) {
            const multiLineParsed = this.parseScoreText(`${windowLines[j]} ${windowLines[j + 1]}`);
            if (multiLineParsed) {
              return multiLineParsed;
            }
          }
        }
      }
    }

    return null;
  }

  private async verifyUsernames(
    scaledBuffer: Buffer,
    scanResult: ScanSuccess,
    player1Usernames: string[],
    player2Usernames: string[],
    accumulatedText: string[],
  ): Promise<ScanResult> {
    if (player1Usernames.length === 0 && player2Usernames.length === 0) {
      return scanResult;
    }

    const fullText = accumulatedText.join(' ');
    let p1Match = player1Usernames.length === 0 ? null : this.matchesAnyUsername(fullText, player1Usernames);
    let p2Match = player2Usernames.length === 0 ? null : this.matchesAnyUsername(fullText, player2Usernames);

    if ((p1Match || player1Usernames.length === 0) && (p2Match || player2Usernames.length === 0)) {
      return {
        ...scanResult,
        player1UsernameMatched: p1Match?.matchedText,
        player2UsernameMatched: p2Match?.matchedText,
      };
    }

    const usernameRegionTexts = await this.scanUsernameRegions(scaledBuffer);
    if (usernameRegionTexts.length > 0) {
      const regionText = usernameRegionTexts.join(' ');
      if (!p1Match && player1Usernames.length > 0) {
        p1Match = this.matchesAnyUsername(regionText, player1Usernames);
      }
      if (!p2Match && player2Usernames.length > 0) {
        p2Match = this.matchesAnyUsername(regionText, player2Usernames);
      }
    }

    if ((p1Match || player1Usernames.length === 0) && (p2Match || player2Usernames.length === 0)) {
      return {
        ...scanResult,
        player1UsernameMatched: p1Match?.matchedText,
        player2UsernameMatched: p2Match?.matchedText,
      };
    }

    // If not found in accumulated text, do a full image OCR pass without whitelists
    let worker;
    try {
      worker = await createQuietWorker();
      
      let cleanedBuffer: Buffer;
      try {
        cleanedBuffer = await sharp(scaledBuffer)
          .greyscale()
          .linear(SCAN_FIND_CONTRAST, 128 * (1 - SCAN_FIND_CONTRAST))
          .sharpen()
          .toBuffer();
      } catch {
        cleanedBuffer = scaledBuffer;
      }

      const { data } = await worker.recognize(cleanedBuffer);
      await worker.terminate();
      worker = undefined;
      
      const raw = (data.text ?? '').trim();
      if (raw) {
        if (!p1Match && player1Usernames.length > 0) p1Match = this.matchesAnyUsername(raw, player1Usernames);
        if (!p2Match && player2Usernames.length > 0) p2Match = this.matchesAnyUsername(raw, player2Usernames);
      }
    } catch (err) {
      if (worker) {
        try {
          await worker.terminate();
        } catch {
          // ignore
        }
      }
    }

    if ((p1Match || player1Usernames.length === 0) && (p2Match || player2Usernames.length === 0)) {
      return {
        ...scanResult,
        player1UsernameMatched: p1Match?.matchedText,
        player2UsernameMatched: p2Match?.matchedText,
      };
    }

    const missing: string[] = [];
    if (!p1Match && player1Usernames.length > 0) missing.push('Player 1');
    if (!p2Match && player2Usernames.length > 0) missing.push('Player 2');

    return {
      failureReason: `Score matched but could not verify ${missing.join(' and ')} username(s) in the screenshot`,
      player1UsernameMatched: p1Match?.matchedText,
      player2UsernameMatched: p2Match?.matchedText,
    };
  }

  private parseScorePatternMatch(text: string): [number, number] | null {
    const match = text.match(SCORE_PATTERN);
    if (!match) {
      return null;
    }

    const a = parseInt(match[1], 10);
    const b = parseInt(match[2], 10);
    if (Number.isNaN(a) || Number.isNaN(b) || a < 0 || b < 0 || a > 20 || b > 20) {
      return null;
    }

    if (a === 0 && b === 0 && !/0\s*[-vV\/]\s*0/.test(text)) {
      return null;
    }

    return [a, b];
  }

  /**
   * Parses "3 - 1", "3-1", "3/1", or "1 90 00 4" (time in middle) into [player1Score, player2Score] or null.
   * Accepts hyphen and slash separators; normalizes newlines; fallback uses first/last digit group when 4+ groups (e.g. score-time-score).
   */
  private parseScoreText(text: string): [number, number] | null {
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return null;
    }

    const parts = normalized.split(/[\-\/]/).map((p) => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      const a = parseInt(parts[0], 10);
      const b = parseInt(parts[1], 10);
      if (!Number.isNaN(a) && !Number.isNaN(b) && a >= 0 && b >= 0 && a <= 20 && b <= 20) {
        if (a === 0 && b === 0 && !/0\s*[\-\/]\s*0/.test(normalized)) {
          return null;
        }
        return [a, b];
      }
    }

    const digitGroups = normalized.match(/\d+/g);
    if (
      digitGroups &&
      digitGroups.length >= 3 &&
      looksLikeClockGroups(digitGroups)
    ) {
      const a = parseInt(digitGroups[0], 10);
      const b = parseInt(digitGroups[digitGroups.length - 1], 10);
      if (!Number.isNaN(a) && !Number.isNaN(b) && a >= 0 && b >= 0 && a <= 20 && b <= 20) {
        if (a === 0 && b === 0 && !/0\s*[\-\/]\s*0/.test(normalized)) {
          return null;
        }
        return [a, b];
      }
    }

    return null;
  }

  private async scanUsernameRegions(scaledBuffer: Buffer): Promise<string[]> {
    const collectedTexts: string[] = [];

    for (const region of USERNAME_REGION_CANDIDATES) {
      const variants = [
        async () =>
          sharp(scaledBuffer)
            .extract(region)
            .greyscale()
            .linear(2.1, 128 * (1 - 2.1))
            .sharpen()
            .toBuffer(),
        async () =>
          sharp(scaledBuffer)
            .extract(region)
            .greyscale()
            .threshold(150)
            .toBuffer(),
      ];

      for (const createCropBuffer of variants) {
        let cropBuffer: Buffer;
        try {
          cropBuffer = await createCropBuffer();
        } catch {
          continue;
        }

        let worker;
        try {
          worker = await createQuietWorker();
          await worker.setParameters({
            tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
          });
          const { data } = await worker.recognize(cropBuffer);
          await worker.terminate();
          worker = undefined;

          const raw = (data.text ?? '').trim();
          if (raw) {
            collectedTexts.push(raw);
          }
        } catch {
          if (worker) {
            try {
              await worker.terminate();
            } catch {
              // ignore
            }
          }
        }
      }
    }

    return collectedTexts;
  }

  private normalizeUsernameValue(value: string): string {
    return value.toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  private normalizeConfusableUsernameValue(value: string): string {
    return this.normalizeUsernameValue(value).replace(/[ol]/g, (char) => {
      if (char === 'o') {
        return '0';
      }

      return '1';
    });
  }

  private extractUsernameCandidates(text: string): string[] {
    if (!text.trim()) {
      return [];
    }

    const candidates = new Set<string>();
    const lines = text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    for (const line of lines) {
      const tokens = line.match(/[A-Za-z0-9]+/g) ?? [];

      for (const token of tokens) {
        if (token.length >= 4) {
          candidates.add(token);
        }
      }

      for (let i = 0; i < tokens.length - 1; i += 1) {
        const combined = `${tokens[i]}${tokens[i + 1]}`;
        if (combined.length >= 6) {
          candidates.add(combined);
        }
      }
    }

    return Array.from(candidates);
  }

  private scoreUsernameCandidate(candidate: string, expectedUsername: string): UsernameMatch | null {
    const normalizedCandidate = this.normalizeUsernameValue(candidate);
    const normalizedExpected = this.normalizeUsernameValue(expectedUsername);

    if (!normalizedCandidate || !normalizedExpected) {
      return null;
    }

    const minCandidateLength = Math.max(6, Math.ceil(normalizedExpected.length * 0.7));
    if (normalizedCandidate.length < minCandidateLength) {
      return null;
    }

    const maxCandidateLength = Math.ceil(normalizedExpected.length * 1.3);
    if (normalizedCandidate.length > maxCandidateLength) {
      return null;
    }

    const distance = levenshtein.get(normalizedCandidate, normalizedExpected);
    const similarity = 1 - distance / Math.max(normalizedCandidate.length, normalizedExpected.length);
    const confusableCandidate = this.normalizeConfusableUsernameValue(candidate);
    const confusableExpected = this.normalizeConfusableUsernameValue(expectedUsername);
    const confusableDistance = levenshtein.get(confusableCandidate, confusableExpected);
    const confusableSimilarity =
      1 - confusableDistance / Math.max(confusableCandidate.length, confusableExpected.length);
    const bestSimilarity = Math.max(similarity, confusableSimilarity);

    if (bestSimilarity < 0.75) {
      return null;
    }

    return {
      expectedUsername,
      matchedText: candidate,
      confidence: bestSimilarity,
    };
  }

  private matchesAnyUsername(text: string, usernames: string[]): UsernameMatch | null {
    if (!text || usernames.length === 0) {
      return null;
    }

    const candidates = this.extractUsernameCandidates(text);
    let bestMatch: UsernameMatch | null = null;

    for (const username of usernames) {
      for (const candidate of candidates) {
        const scored = this.scoreUsernameCandidate(candidate, username);
        if (!scored) {
          continue;
        }

        if (!bestMatch || scored.confidence > bestMatch.confidence) {
          bestMatch = scored;
        }
      }
    }

    return bestMatch;
  }

  /**
   * Crop a specific region from a scaled 1080p frame and run OCR with configurable preprocessing.
   */
  async extractTextFromRegion(
    imageBuffer: Buffer,
    region: { left: number; top: number; width: number; height: number },
    options?: { threshold?: number; contrast?: number },
  ): Promise<string> {
    let scaledBuffer: Buffer;
    try {
      scaledBuffer = await sharp(imageBuffer)
        .resize(SCALE_TARGET.width, SCALE_TARGET.height, {
          fit: 'cover',
          position: 'centre',
          withoutEnlargement: false,
        })
        .toBuffer();
    } catch (err) {
      this.logger.warn(
        `extractTextFromRegion scale failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return '';
    }

    let cropBuffer: Buffer;
    try {
      let pipeline = sharp(scaledBuffer).extract(region).greyscale();
      if (options?.contrast) {
        pipeline = pipeline.linear(
          options.contrast,
          128 * (1 - options.contrast),
        ) as typeof pipeline;
        pipeline = pipeline.sharpen() as typeof pipeline;
      } else if (options?.threshold != null) {
        pipeline = pipeline.threshold(options.threshold) as typeof pipeline;
      } else {
        pipeline = pipeline.threshold(OCR_THRESHOLD) as typeof pipeline;
      }
      cropBuffer = await pipeline.toBuffer();
    } catch (err) {
      this.logger.warn(
        `extractTextFromRegion crop failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return '';
    }

    let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
    try {
      worker = await createQuietWorker();
      const { data } = await worker.recognize(cropBuffer);
      await worker.terminate();
      worker = undefined;
      return (data.text ?? '').trim();
    } catch (err) {
      if (worker) {
        try {
          await worker.terminate();
        } catch {
          /* ignore */
        }
      }
      this.logger.warn(
        `extractTextFromRegion OCR failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return '';
    }
  }

  /**
   * Full-frame OCR for arbitrary on-screen text (e.g. match-room verification overlay).
   */
  async extractRawTextFromImageBuffer(imageBuffer: Buffer): Promise<string> {
    let scaledBuffer: Buffer;
    try {
      scaledBuffer = await sharp(imageBuffer)
        .resize(SCALE_TARGET.width, SCALE_TARGET.height, {
          fit: 'cover',
          position: 'centre',
          withoutEnlargement: false,
        })
        .greyscale()
        .linear(SCAN_FIND_CONTRAST, 128 * (1 - SCAN_FIND_CONTRAST))
        .sharpen()
        .toBuffer();
    } catch (err) {
      this.logger.warn(
        `extractRawTextFromImageBuffer preprocess failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return '';
    }
    let worker: Awaited<ReturnType<typeof createWorker>> | undefined;
    try {
      worker = await createQuietWorker();
      const { data } = await worker.recognize(scaledBuffer);
      await worker.terminate();
      worker = undefined;
      return (data.text ?? '').trim();
    } catch (err) {
      if (worker) {
        try {
          await worker.terminate();
        } catch {
          /* ignore */
        }
      }
      this.logger.warn(
        `extractRawTextFromImageBuffer OCR failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return '';
    }
  }
}
