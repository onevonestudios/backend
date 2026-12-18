import { MatchListener } from './match.listener';
import { MatchResultConfirmedEvent } from '../events';

function createListener(isMobileDaily: boolean) {
  const prisma: any = {
    mobileDailyMatch: {
      findUnique: jest.fn(async () => (isMobileDaily ? { id: 'dm1' } : null)),
    },
    matchResult: { findUnique: jest.fn(async () => null) },
  };
  const ranking: any = { recalculateUsersFromCompetition: jest.fn() };
  const achievements: any = { evaluate: jest.fn() };
  const listener = new MatchListener(
    prisma,
    {} as any,
    ranking,
    achievements,
    {} as any,
  );
  return { listener, prisma, ranking };
}

const event = new MatchResultConfirmedEvent(
  'm1',
  'league',
  'season',
  'p1',
  'p2',
  2,
  1,
  'p2',
);

describe('MatchListener.handleMatchResultConfirmed', () => {
  it('leaves console stats and rank untouched for FC Mobile daily matches', async () => {
    const { listener, prisma, ranking } = createListener(true);
    await listener.handleMatchResultConfirmed(event);
    expect(prisma.matchResult.findUnique).not.toHaveBeenCalled();
    expect(ranking.recalculateUsersFromCompetition).not.toHaveBeenCalled();
  });

  it('still processes console matches', async () => {
    const { listener, prisma } = createListener(false);
    await listener.handleMatchResultConfirmed(event);
    expect(prisma.matchResult.findUnique).toHaveBeenCalledWith({
      where: { matchId: 'm1' },
    });
  });
});
