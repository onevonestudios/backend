import { Injectable, Logger } from '@nestjs/common';
import { createWorker } from 'tesseract.js';
import sharp from 'sharp';
import * as fs from 'fs/promises';
import * as path from 'path';

export type ScanSuccess = { player1Score: number; player2Score: number };
export type ScanFailure = { failureReason: string };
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
  { left: 800, top: 115, width: 320, height: 90 },                    // Top-center (fulltime_2)
  { left: 700, top: 880, width: 520, height: 200, threshold: 160 },    // Bottom-center (fulltime_1, darker bar)
  { left: 900, top: 50, width: 120, height: 60 },                     // Top-right (in-game HUD)
];

const FULL_TIME_LAYOUT_REGION = { left: 560, top: 780, width: 820, height: 240 };
const TOP_SCOREBOARD_REGION = { left: 380, top: 0, width: 1180, height: 260 };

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
  async getScoreFromScreenshot(imageSource: string | Buffer): Promise<ScanResult | null> {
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

    const scanFindResult = await this.scanAndFindScore(scaledBuffer);
    if (scanFindResult) {
      return scanFindResult;
    }

    let worker;
    let lastFailureReason = 'No valid score in any region';
    try {
      worker = await createWorker('eng');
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
        const parsed = this.parseScoreText(text?.trim() ?? '');
        if (parsed) {
          await worker.terminate();
          return { player1Score: parsed[0], player2Score: parsed[1] };
        }
        lastFailureReason = `OCR could not parse score from text: "${text?.trim() ?? ''}"`;
      }

      await worker.terminate();
      worker = undefined;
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
  private async scanAndFindScore(scaledBuffer: Buffer): Promise<ScanResult | null> {
    const topScoreboardResult = await this.scanTopScoreboardWindow(scaledBuffer);
    if (topScoreboardResult) {
      return topScoreboardResult;
    }

    const focusedFullTimeResult = await this.scanFocusedFullTimeWindow(scaledBuffer);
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
      worker = await createWorker('eng');
      const { data } = await worker.recognize(cleanedBuffer);
      await worker.terminate();
      worker = undefined;

      const raw = (data.text ?? '').trim();
      const anchoredScore = this.findScoreBelowFullTime(data.words ?? []);
      if (anchoredScore) {
        return { player1Score: anchoredScore[0], player2Score: anchoredScore[1] };
      }

      if (raw) {
        this.logger.debug(`Scan-and-find raw OCR: ${raw.slice(0, 200)}`);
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
   * Some post-match screens keep the score in a top-center scoreboard instead of
   * the lower FULL-TIME banner. This pass targets that layout first.
   */
  private async scanTopScoreboardWindow(scaledBuffer: Buffer): Promise<ScanResult | null> {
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
        worker = await createWorker('eng');
        const { data } = await worker.recognize(cropBuffer);
        await worker.terminate();
        worker = undefined;

        const raw = (data.text ?? '').trim();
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
  private async scanFocusedFullTimeWindow(scaledBuffer: Buffer): Promise<ScanResult | null> {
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
      worker = await createWorker('eng');
      const { data } = await worker.recognize(cropBuffer);
      await worker.terminate();
      worker = undefined;

      const raw = (data.text ?? '').trim();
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

      return word.bbox.y0 >= 150 && word.bbox.y1 <= 260;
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
    if (digitGroups && digitGroups.length >= 2) {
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
}
