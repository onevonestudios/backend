import { FC_MOBILE_GAME_VERSION } from '../fc-mobile/fc-mobile.helpers';

type LinkClient = {
  gamingPlatformLink: {
    updateMany: (args: {
      where: { userId: string; gameVersion: string };
      data: { platformId: string };
    }) => Promise<unknown>;
  };
};

/** Keep FC Mobile `GamingPlatformLink.platformId` equal to `Profile.displayName`. */
export async function syncFcMobileGametag(
  prisma: LinkClient,
  userId: string,
  displayName: string,
): Promise<void> {
  await prisma.gamingPlatformLink.updateMany({
    where: { userId, gameVersion: FC_MOBILE_GAME_VERSION },
    data: { platformId: displayName },
  });
}
