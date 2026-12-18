import { CoinAccountKind, CoinCompetitionType } from '@prisma/client';

/** 1 coin = ₦1 = 100 kobo. */
export const DEFAULT_COIN_PEG_KOBO = 100;

/** 1% conversion fee unless overridden. */
export const DEFAULT_CONVERSION_FEE_BPS = 100;

export const ISSUED_OWNER_KEY = 'issued';
export const HOUSE_OWNER_KEY = 'house';

export function userOwnerKey(userId: string): string {
  return `user:${userId}`;
}

export function escrowOwnerKey(
  competitionType: CoinCompetitionType,
  competitionId: string,
): string {
  return `escrow:${competitionType}:${competitionId}`;
}

export const SYSTEM_ACCOUNT_KINDS = {
  ISSUED: CoinAccountKind.ISSUED,
  HOUSE: CoinAccountKind.HOUSE,
} as const;
