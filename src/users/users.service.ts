import { Injectable, NotFoundException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { LinkPlatformDto } from './dto/link-platform.dto';
import { SetUserSkillTierDto } from './dto/set-user-skill-tier.dto';
import { User } from '@prisma/client';
import { GameVersion } from '@prisma/client';
import { VerificationStatus } from '@prisma/client';

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService) { }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        profile: true,
        gamingPlatformLinks: true,
        oauthAccounts: {
          select: {
            id: true,
            provider: true,
            username: true,
            displayName: true,
            avatarUrl: true,
            email: true,
            createdAt: true,
          },
        },
        skillVerifications: {
          where: {
            status: 'APPROVED',
          },
          orderBy: {
            createdAt: 'desc',
          },
          take: 1,
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone,
      dob: user.dob,
      gender: user.gender,
      role: user.role,
      emailVerified: user.emailVerified,
      profile: user.profile,
      gamingPlatformLinks: user.gamingPlatformLinks,
      oauthAccounts: user.oauthAccounts,
      skillTier: user.skillVerifications[0]?.skillTier || null,
    };
  }

  async updateProfile(userId: string, updateProfileDto: UpdateProfileDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Check phone uniqueness if phone is being updated
    if (updateProfileDto.phone !== undefined && updateProfileDto.phone !== user.phone) {
      const existingUser = await this.prisma.user.findUnique({
        where: { phone: updateProfileDto.phone },
      });
      if (existingUser && existingUser.id !== userId) {
        throw new ConflictException('Phone number is already in use');
      }
    }

    // Separate User fields from Profile fields
    const userFields: any = {};
    const profileFields: any = {};

    if (updateProfileDto.firstName !== undefined) userFields.firstName = updateProfileDto.firstName;
    if (updateProfileDto.lastName !== undefined) userFields.lastName = updateProfileDto.lastName;
    if (updateProfileDto.phone !== undefined) userFields.phone = updateProfileDto.phone;
    if (updateProfileDto.dob !== undefined) {
      // Convert string to Date if needed
      userFields.dob = typeof updateProfileDto.dob === 'string'
        ? new Date(updateProfileDto.dob)
        : updateProfileDto.dob;
    }
    if (updateProfileDto.gender !== undefined) userFields.gender = updateProfileDto.gender;

    if (updateProfileDto.displayName !== undefined) profileFields.displayName = updateProfileDto.displayName;
    if (updateProfileDto.bio !== undefined) profileFields.bio = updateProfileDto.bio;
    if (updateProfileDto.avatarUrl !== undefined) profileFields.avatarUrl = updateProfileDto.avatarUrl;
    if (updateProfileDto.preferredGameVersion !== undefined) profileFields.preferredGameVersion = updateProfileDto.preferredGameVersion;

    // Update User fields if any
    let updatedUser = user;
    if (Object.keys(userFields).length > 0) {
      updatedUser = await this.prisma.user.update({
        where: { id: userId },
        data: userFields,
        include: { profile: true },
      });
    }

    // Update or create Profile
    let updatedProfile = user.profile;
    if (Object.keys(profileFields).length > 0) {
      if (user.profile) {
        updatedProfile = await this.prisma.profile.update({
          where: { id: user.profile.id },
          data: profileFields,
        });
      } else {
        // Profile doesn't exist, create it with required displayName
        if (!profileFields.displayName) {
          profileFields.displayName = user.email?.split('@')[0] || 'User';
        }
        updatedProfile = await this.prisma.profile.create({
          data: {
            userId,
            ...profileFields,
          },
        });
      }
    }

    // Return combined user and profile data
    return {
      id: updatedUser.id,
      email: updatedUser.email,
      firstName: updatedUser.firstName,
      lastName: updatedUser.lastName,
      phone: updatedUser.phone,
      dob: updatedUser.dob,
      gender: updatedUser.gender,
      profile: updatedProfile,
    };
  }

  async linkGamingPlatform(userId: string, linkPlatformDto: LinkPlatformDto) {
    const { platform, platformId, gameVersion } = linkPlatformDto;

    // Check if link already exists
    const existingLink = await this.prisma.gamingPlatformLink.findUnique({
      where: {
        userId_platform_gameVersion: {
          userId,
          platform,
          gameVersion,
        },
      },
    });

    if (existingLink) {
      throw new ConflictException(
        `Platform ${platform} for ${gameVersion} is already linked`,
      );
    }

    const link = await this.prisma.gamingPlatformLink.create({
      data: {
        userId,
        platform,
        platformId,
        gameVersion,
      },
    });

    return link;
  }

  async unlinkGamingPlatform(userId: string, linkId: string) {
    const link = await this.prisma.gamingPlatformLink.findFirst({
      where: {
        id: linkId,
        userId,
      },
    });

    if (!link) {
      throw new NotFoundException('Platform link not found');
    }

    await this.prisma.gamingPlatformLink.delete({
      where: { id: linkId },
    });

    return { message: 'Platform unlinked successfully' };
  }

  async getUserById(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        profile: true,
        gamingPlatformLinks: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return user;
  }

  async getAllUsers(page: number = 1, limit: number = 20) {
    const skip = (page - 1) * limit;

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        skip,
        take: limit,
        include: {
          profile: true,
          skillVerifications: {
            where: { status: VerificationStatus.APPROVED },
            orderBy: { reviewedAt: 'desc' },
            take: 1,
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
      }),
      this.prisma.user.count(),
    ]);

    const data = users.map((u) => {
      const { skillVerifications, ...rest } = u;
      const skillTier = skillVerifications[0]?.skillTier ?? null;
      return { ...rest, skillTier };
    });

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async setUserSkillTier(
    userId: string,
    adminId: string,
    dto: SetUserSkillTierDto,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const gameVersion = (dto.gameVersion as GameVersion) || GameVersion.FC25;

    await this.prisma.skillVerification.create({
      data: {
        userId,
        gameVersion,
        screenshotUrl: 'admin-override',
        status: VerificationStatus.APPROVED,
        skillTier: dto.skillTier,
        reviewedBy: adminId,
        reviewedAt: new Date(),
      },
    });

    return this.getProfile(userId);
  }
}

