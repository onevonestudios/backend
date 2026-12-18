import { FC_MOBILE_GAME_VERSION } from '../fc-mobile/fc-mobile.helpers';
import { syncFcMobileGametag } from './sync-fc-mobile-gametag';

describe('syncFcMobileGametag', () => {
  it('rewrites every FC Mobile platform link to the shared display name', async () => {
    const updateMany = jest.fn(async () => ({ count: 1 }));
    await syncFcMobileGametag(
      { gamingPlatformLink: { updateMany } },
      'u1',
      'Ace10',
    );
    expect(updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', gameVersion: FC_MOBILE_GAME_VERSION },
      data: { platformId: 'Ace10' },
    });
  });
});
