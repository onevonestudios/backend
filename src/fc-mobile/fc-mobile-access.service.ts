import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import {
  MobilePrizePeriodKind,
  OAuthProvider,
  Platform,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { ProfileDisplayNameService } from '../database/profile-display-name.service';
import {
  formatLocalNgPhone,
  normalizeNigerianMsisdn,
} from '../auth/phone.util';
import { CoinService } from '../coins/coin.service';
import { FcMobileConfigService } from './fc-mobile-config.service';
import {
  FC_MOBILE_GAME_VERSION,
  FC_MOBILE_VAS_KEYWORD,
  FC_MOBILE_VAS_SHORT_CODE,
  MOBILE_PLATFORMS,
  presenceCutoff,
  fcMobileVasSmsInstruction,
  dateKey,
  isMobilePlatform,
  monthDayRange,
  monthStartOf,
  passDaysRequired,
  periodEndsAt,
  todayLagos,
} from './fc-mobile.helpers';

const STREAM_PROVIDERS: OAuthProvider[] = [
  OAuthProvider.TWITCH,
  OAuthProvider.YOUTUBE,
];

// MOBILE keeps a link for name-only profiles; it isn't a selectable device.
const MOBILE_LINK_PLATFORMS = [...MOBILE_PLATFORMS, Platform.MOBILE];

export type MobileProfile = { platform: Platform | null; inGameName: string };

function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002'
  );
}

@Injectable()
export class FcMobileAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly coins: CoinService,
    private readonly config: FcMobileConfigService,
    private readonly profileDisplayName: ProfileDisplayNameService,
  ) {}

  async getProfile(userId: string): Promise<MobileProfile | null> {
    const link = await this.prisma.gamingPlatformLink.findFirst({
      where: {
        userId,
        gameVersion: FC_MOBILE_GAME_VERSION,
        platform: { in: MOBILE_LINK_PLATFORMS },
      },
      orderBy: { updatedAt: 'desc' },
    });
    if (!link) return null;
    return {
      platform: link.platform === Platform.MOBILE ? null : link.platform,
      inGameName: link.platformId,
    };
  }

  async requireProfile(userId: string): Promise<MobileProfile> {
    const profile = await this.getProfile(userId);
    if (!profile) {
      throw new ForbiddenException(
        'Add your In-game Username (IGN) before playing',
      );
    }
    return profile;
  }

  /** Omit the device for a name-only edit; pass null to clear a selection. */
  async saveProfile(
    userId: string,
    device: Platform | null | undefined,
    inGameName: string,
  ): Promise<MobileProfile> {
    if (device != null && !isMobilePlatform(device)) {
      throw new BadRequestException('FC Mobile device must be ANDROID or IOS');
    }
    const name = inGameName.trim();
    if (/\s/.test(name)) {
      throw new BadRequestException(
        'In-game Username (IGN) cannot contain spaces',
      );
    }
    if (name.length < 2 || name.length > 50) {
      throw new BadRequestException(
        'In-game Username (IGN) must be between 2 and 50 characters',
      );
    }
    const taken = await this.profileDisplayName.isTaken(name, userId);
    if (taken) {
      throw new ConflictException(
        'This In-game Username (IGN) is already taken',
      );
    }
    const selected =
      device === undefined
        ? ((await this.getProfile(userId))?.platform ?? null)
        : device;
    const platform = selected ?? Platform.MOBILE;
    await this.prisma.$transaction([
      this.prisma.gamingPlatformLink.deleteMany({
        where: {
          userId,
          gameVersion: FC_MOBILE_GAME_VERSION,
          platform: { in: MOBILE_LINK_PLATFORMS.filter((p) => p !== platform) },
        },
      }),
      this.prisma.gamingPlatformLink.upsert({
        where: {
          userId_platform_gameVersion: {
            userId,
            platform,
            gameVersion: FC_MOBILE_GAME_VERSION,
          },
        },
        create: {
          userId,
          platform,
          platformId: name,
          gameVersion: FC_MOBILE_GAME_VERSION,
        },
        update: { platformId: name },
      }),
      this.prisma.profile.update({
        where: { userId },
        data: { displayName: name },
      }),
    ]);
    return { platform: selected, inGameName: name };
  }

  /** Unique Nigerian MSISDN on the account. Used for wallet and airtime. */
  async savePhone(
    userId: string,
    phone: string,
  ): Promise<{ phone: string; phoneLocal: string }> {
    const msisdn = normalizeNigerianMsisdn(phone);
    if (!msisdn) {
      throw new BadRequestException('Enter a valid Nigerian phone number');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { phone: true },
    });
    if (user?.phone !== msisdn) {
      const taken = await this.prisma.user.findFirst({
        where: { phone: msisdn, id: { not: userId } },
        select: { id: true },
      });
      if (taken) {
        throw new ConflictException(
          'This phone number is already on another account',
        );
      }
      await this.prisma.user.update({
        where: { id: userId },
        data: { phone: msisdn },
      });
    }
    return { phone: msisdn, phoneLocal: formatLocalNgPhone(msisdn) };
  }

  async hasStreamLinked(userId: string): Promise<boolean> {
    const count = await this.prisma.oAuthAccount.count({
      where: { userId, provider: { in: STREAM_PROVIDERS } },
    });
    return count > 0;
  }

  async hasDayPass(userId: string, now: Date = new Date()): Promise<boolean> {
    const pass = await this.prisma.mobileDayPass.findUnique({
      where: { userId_day: { userId, day: todayLagos(now) } },
      select: { id: true },
    });
    return !!pass;
  }

  /** Charges once per Lagos day. Calling again the same day returns the existing pass. */
  async buyDayPass(userId: string, now: Date = new Date()) {
    await this.requireProfile(userId);
    const day = todayLagos(now);
    const existing = await this.prisma.mobileDayPass.findUnique({
      where: { userId_day: { userId, day } },
    });
    if (existing) {
      return { day: dateKey(day), coins: existing.coins, alreadyOwned: true };
    }
    const { dayPassCoins } = await this.config.get();
    try {
      await this.prisma.$transaction(async (tx) => {
        const pass = await tx.mobileDayPass.create({
          data: { userId, day, coins: dayPassCoins },
        });
        const debit = await this.coins.debitToHouse(
          userId,
          dayPassCoins,
          {
            referenceType: 'MobileDayPass',
            referenceId: `${userId}:${dateKey(day)}`,
            metadata: { day: dateKey(day) },
          },
          tx,
        );
        await tx.mobileDayPass.update({
          where: { id: pass.id },
          data: { postingId: debit.postingId },
        });
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return { day: dateKey(day), coins: dayPassCoins, alreadyOwned: true };
      }
      throw err;
    }
    return { day: dateKey(day), coins: dayPassCoins, alreadyOwned: false };
  }

  /**
   * Stores the billing MSISDN (updates the account phone when it changed)
   * and returns the SMS the player must send. The aggregator webhook is not
   * wired yet — `completeDayPassVas` currently treats that SMS as paid.
   */
  async startDayPassVas(userId: string, phone: string, now: Date = new Date()) {
    await this.requireProfile(userId);
    const saved = await this.savePhone(userId, phone);
    return {
      ...saved,
      keyword: FC_MOBILE_VAS_KEYWORD,
      shortCode: FC_MOBILE_VAS_SHORT_CODE,
      instruction: fcMobileVasSmsInstruction(),
      alreadyOwned: await this.hasDayPass(userId, now),
    };
  }

  /**
   * Stub until the VAS aggregator notifies us: treat the SMS as billed and
   * grant today’s pass without debiting wallet coins.
   */
  async completeDayPassVas(userId: string, now: Date = new Date()) {
    await this.requireProfile(userId);
    const day = todayLagos(now);
    const existing = await this.prisma.mobileDayPass.findUnique({
      where: { userId_day: { userId, day } },
    });
    if (existing) {
      return {
        day: dateKey(day),
        coins: existing.coins,
        alreadyOwned: true,
        source: 'VAS' as const,
      };
    }
    const { dayPassCoins } = await this.config.get();
    try {
      await this.prisma.mobileDayPass.create({
        data: { userId, day, coins: dayPassCoins },
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        return {
          day: dateKey(day),
          coins: dayPassCoins,
          alreadyOwned: true,
          source: 'VAS' as const,
        };
      }
      throw err;
    }
    return {
      day: dateKey(day),
      coins: dayPassCoins,
      alreadyOwned: false,
      source: 'VAS' as const,
    };
  }

  /**
   * Players whose FC Mobile app heartbeated within the presence window.
   * Queue MATCHED rows are not a proxy for “still in the app”.
   */
  async countPlayersOnline(now: Date = new Date()): Promise<number> {
    return this.prisma.user.count({
      where: { fcMobileLastSeenAt: { gte: presenceCutoff(now) } },
    });
  }

  async touchPresence(
    userId: string,
    now: Date = new Date(),
  ): Promise<{ playersOnline: number }> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { fcMobileLastSeenAt: now },
    });
    return { playersOnline: await this.countPlayersOnline(now) };
  }

  async clearPresence(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { fcMobileLastSeenAt: null },
    });
  }

  async dismissWelcome(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { fcMobileWelcomePending: false },
      select: { id: true },
    });
  }

  /** Everything the Play screen needs in one call. */
  async status(userId: string, now: Date = new Date()) {
    await this.touchPresence(userId, now);
    const day = todayLagos(now);
    const monthStart = monthStartOf(day);
    const [
      profile,
      streamLinked,
      dayPass,
      balanceCoins,
      config,
      standings,
      passDays,
      user,
      playersOnline,
    ] = await Promise.all([
      this.getProfile(userId),
      this.hasStreamLinked(userId),
      this.hasDayPass(userId, now),
      this.coins.getUserBalance(userId),
      this.config.get(),
      this.prisma.mobileStanding.findMany({
        where: {
          userId,
          OR: [
            { kind: MobilePrizePeriodKind.DAY, periodStart: day },
            { kind: MobilePrizePeriodKind.MONTH, periodStart: monthStart },
          ],
        },
      }),
      this.prisma.mobileDayPass.count({
        where: { userId, day: monthDayRange(monthStart) },
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { phone: true, profile: { select: { displayName: true } } },
      }),
      this.countPlayersOnline(now),
    ]);
    const totals = (kind: MobilePrizePeriodKind) => {
      const s = standings.find((row) => row.kind === kind);
      return {
        points: s?.points ?? 0,
        played: s?.played ?? 0,
        wins: s?.wins ?? 0,
        draws: s?.draws ?? 0,
        losses: s?.losses ?? 0,
      };
    };
    const required = passDaysRequired(config.monthlyMinPassDays, monthStart);
    return {
      phone: user?.phone ?? null,
      displayName: user?.profile?.displayName ?? null,
      playersOnline,
      profile,
      streamLinked,
      hasDayPass: dayPass,
      balanceCoins,
      today: dateKey(day),
      dayEndsAt: periodEndsAt(MobilePrizePeriodKind.DAY, day).toISOString(),
      monthStart: dateKey(monthStart),
      monthEndsAt: periodEndsAt(
        MobilePrizePeriodKind.MONTH,
        monthStart,
      ).toISOString(),
      prices: { dayPassCoins: config.dayPassCoins },
      prizes: {
        daily: config.dailyPrizeCoins,
        monthly: config.monthlyPrizeCoins,
      },
      day: totals(MobilePrizePeriodKind.DAY),
      month: {
        ...totals(MobilePrizePeriodKind.MONTH),
        passDays,
        passDaysRequired: required,
        qualified: passDays >= required,
      },
    };
  }
}
