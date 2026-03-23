import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

@Injectable()
export class FollowsService {
  constructor(private readonly prisma: PrismaService) {}

  async followPlayer(followerUserId: string, followedUserId: string) {
    if (followerUserId === followedUserId) {
      throw new BadRequestException('You cannot follow yourself');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: followedUserId },
      select: { id: true },
    });

    if (!user) {
      throw new NotFoundException('Player not found');
    }

    await this.prisma.userFollowPlayer.upsert({
      where: {
        followerUserId_followedUserId: {
          followerUserId,
          followedUserId,
        },
      },
      create: {
        followerUserId,
        followedUserId,
      },
      update: {},
    });

    return { following: true };
  }

  async unfollowPlayer(followerUserId: string, followedUserId: string) {
    await this.prisma.userFollowPlayer.deleteMany({
      where: {
        followerUserId,
        followedUserId,
      },
    });

    return { following: false };
  }

  async followLeague(followerUserId: string, leagueId: string) {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      select: { id: true },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    await this.prisma.userFollowLeague.upsert({
      where: {
        followerUserId_leagueId: {
          followerUserId,
          leagueId,
        },
      },
      create: {
        followerUserId,
        leagueId,
      },
      update: {},
    });

    return { following: true };
  }

  async unfollowLeague(followerUserId: string, leagueId: string) {
    await this.prisma.userFollowLeague.deleteMany({
      where: {
        followerUserId,
        leagueId,
      },
    });

    return { following: false };
  }

  async getMyFollowing(userId: string) {
    const [players, leagues] = await Promise.all([
      this.prisma.userFollowPlayer.findMany({
        where: { followerUserId: userId },
        orderBy: { createdAt: 'desc' },
        include: {
          followed: {
            include: {
              profile: true,
            },
          },
        },
      }),
      this.prisma.userFollowLeague.findMany({
        where: { followerUserId: userId },
        orderBy: { createdAt: 'desc' },
        include: {
          league: {
            include: {
              division: true,
            },
          },
        },
      }),
    ]);

    return {
      followedPlayerIds: players.map((entry) => entry.followedUserId),
      followedLeagueIds: leagues.map((entry) => entry.leagueId),
      players: players.map((entry) => ({
        id: entry.followed.id,
        displayName:
          entry.followed.profile?.displayName || entry.followed.email || 'Unknown',
        avatarUrl: entry.followed.profile?.avatarUrl ?? null,
        skillTier: entry.followed.skillTier,
        createdAt: entry.createdAt,
      })),
      leagues: leagues.map((entry) => ({
        id: entry.league.id,
        name: entry.league.name,
        divisionName: entry.league.division?.name ?? null,
        status: entry.league.status,
        createdAt: entry.createdAt,
      })),
    };
  }

  async getFollowedPlayerIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.userFollowPlayer.findMany({
      where: { followerUserId: userId },
      select: { followedUserId: true },
    });

    return rows.map((row) => row.followedUserId);
  }

  async getFollowedLeagueIds(userId: string): Promise<string[]> {
    const rows = await this.prisma.userFollowLeague.findMany({
      where: { followerUserId: userId },
      select: { leagueId: true },
    });

    return rows.map((row) => row.leagueId);
  }

  async getFollowerIdsForPlayer(userId: string): Promise<string[]> {
    const rows = await this.prisma.userFollowPlayer.findMany({
      where: { followedUserId: userId },
      select: { followerUserId: true },
    });

    return rows.map((row) => row.followerUserId);
  }

  async getFollowerIdsForLeague(leagueId: string): Promise<string[]> {
    const rows = await this.prisma.userFollowLeague.findMany({
      where: { leagueId },
      select: { followerUserId: true },
    });

    return rows.map((row) => row.followerUserId);
  }
}
