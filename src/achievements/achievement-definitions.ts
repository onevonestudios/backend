import { AchievementCode } from '@prisma/client';

export interface AchievementDefinition {
  code: AchievementCode;
  title: string;
  description: string;
  icon: string;
}

export const ACHIEVEMENT_DEFINITIONS: Record<
  AchievementCode,
  AchievementDefinition
> = {
  WIN_STREAK_5: {
    code: 'WIN_STREAK_5',
    title: 'On Fire',
    description: 'Win 5 matches in a row.',
    icon: 'flame',
  },
  GOALS_50: {
    code: 'GOALS_50',
    title: 'Goal Machine',
    description: 'Score 50 goals across competitions.',
    icon: 'target',
  },
  PROMOTION_ACHIEVED: {
    code: 'PROMOTION_ACHIEVED',
    title: 'Promoted',
    description: 'Earn promotion at the end of a season.',
    icon: 'trending-up',
  },
  CLEAN_SHEETS_10: {
    code: 'CLEAN_SHEETS_10',
    title: 'Brick Wall',
    description: 'Keep 10 clean sheets.',
    icon: 'shield',
  },
};
