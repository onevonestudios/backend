/**
 * Match verification code vs arbitrary text (OCR output, stream title, etc.).
 */
export function textContainsVerificationCode(
  fullText: string,
  code: string,
): boolean {
  const compact = (s: string) => s.replace(/[\s_\-]+/g, '').toUpperCase();
  const c = compact(code.trim());
  if (c.length < 4) return false;
  const t = fullText.toUpperCase();
  if (t.replace(/\s+/g, '').includes(c)) return true;
  return compact(fullText).includes(c);
}

/** Room code in stream title / OCR (same normalization as verification tokens). */
export function textContainsRoomCode(fullText: string, roomCode: string): boolean {
  return textContainsVerificationCode(fullText, roomCode);
}
