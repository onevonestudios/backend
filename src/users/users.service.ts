import { Injectable, NotFoundException, ConflictException, ForbiddenException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { EmailService } from '../common/email/email.service';
import { TwitchOAuthService } from '../auth/oauth/twitch-oauth.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { LinkPlatformDto } from './dto/link-platform.dto';
import { SetUserSkillTierDto } from './dto/set-user-skill-tier.dto';
import { BulkSetUserSkillTierDto } from './dto/bulk-set-skill-tier.dto';
import { InviteAdminDto } from './dto/invite-admin.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { Prisma, User } from '@prisma/client';
import { OAuthProvider, VerificationStatus } from '@prisma/client';
import { GameVersionService } from '../game-version/game-version.service';
import { SeasonPeriodStatus, UserRole } from '@prisma/client';
import { AuditAction } from '@prisma/client';
import * as crypto from 'crypto';
import * as bcrypt from 'bcrypt';

/** User fields that must never be returned by any API (auth tokens, password hash, etc.) */
const SENSITIVE_USER_KEYS = [
  'password',
  'emailVerificationToken',
  'passwordResetToken',
  'passwordResetExpires',
] as const;

function omitSensitiveUserFields<T extends Record<string, unknown>>(obj: T): Omit<T, (typeof SENSITIVE_USER_KEYS)[number]> {
  const out = { ...obj };
  for (const key of SENSITIVE_USER_KEYS) {
    if (key in out) {
      delete out[key];
    }
  }
  return out as Omit<T, (typeof SENSITIVE_USER_KEYS)[number]>;
}

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private emailService: EmailService,
    private gameVersionService: GameVersionService,
    private twitchOAuthService: TwitchOAuthService,
  ) {}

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

    let profile = user.profile;
    if (profile?.preferredGameVersion) {
      const isActive = await this.gameVersionService.isActiveCode(profile.preferredGameVersion);
      if (!isActive) {
        profile = profile ? { ...profile, preferredGameVersion: null } : null;
      }
    }

    const deleteRequestedAt = (user as { deleteRequestedAt?: Date | null }).deleteRequestedAt;
    const deletedAt = (user as { deletedAt?: Date | null }).deletedAt;
    const pendingDeletion = !!deleteRequestedAt && !deletedAt;
    const deleteAt = pendingDeletion && deleteRequestedAt
      ? new Date(deleteRequestedAt.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString()
      : undefined;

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
      profile,
      gamingPlatformLinks: user.gamingPlatformLinks,
      oauthAccounts: user.oauthAccounts,
      skillTier: user.skillVerifications[0]?.skillTier || null,
      requiresPasswordSetup: user.password === null || user.password === '',
      ...(pendingDeletion && { pendingDeletion: true, deleteAt }),
    };
  }

  async requestAccountDeletion(userId: string): Promise<{ deleteAt: string }> {
    const deleteRequestedAt = new Date();
    const deleteAt = new Date(deleteRequestedAt.getTime() + 7 * 24 * 60 * 60 * 1000);

    await this.prisma.user.update({
      where: { id: userId },
      data: { deleteRequestedAt },
    });

    await this.audit.log({
      actorId: userId,
      action: AuditAction.ACCOUNT_DELETION_REQUESTED,
      entityType: 'User',
      entityId: userId,
      details: { deleteAt: deleteAt.toISOString() },
    });

    return { deleteAt: deleteAt.toISOString() };
  }

  async cancelAccountDeletion(userId: string) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { deleteRequestedAt: null },
    });

    await this.audit.log({
      actorId: userId,
      action: AuditAction.ACCOUNT_DELETION_CANCELLED,
      entityType: 'User',
      entityId: userId,
      details: {},
    });

    return this.getProfile(userId);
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
    if (updateProfileDto.timezone !== undefined) profileFields.timezone = updateProfileDto.timezone;
    if (updateProfileDto.preferredGameVersion !== undefined) {
      const val = updateProfileDto.preferredGameVersion;
      if (val === null || val === '') {
        profileFields.preferredGameVersion = null;
      } else {
        const isActive = await this.gameVersionService.isActiveCode(val);
        if (!isActive) {
          throw new BadRequestException(`Game version "${val}" is not active or does not exist`);
        }
        profileFields.preferredGameVersion = val;
      }
    }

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

    const isActive = await this.gameVersionService.isActiveCode(gameVersion);
    if (!isActive) {
      throw new BadRequestException(`Game version "${gameVersion}" is not active or does not exist`);
    }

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

  private static readonly OAUTH_PROVIDERS: OAuthProvider[] = ['TWITCH', 'DISCORD', 'EA', 'PSN', 'STEAM'];

  async unlinkOAuthAccount(userId: string, provider: string) {
    const providerEnum = provider.toUpperCase() as OAuthProvider;
    if (!UsersService.OAUTH_PROVIDERS.includes(providerEnum)) {
      throw new BadRequestException(`Invalid OAuth provider: ${provider}`);
    }

    const oauthAccount = await this.prisma.oAuthAccount.findFirst({
      where: {
        userId,
        provider: providerEnum,
      },
    });

    if (!oauthAccount) {
      throw new NotFoundException('Linked account not found');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        oauthAccounts: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const hasPassword = !!user.password;
    const oauthCount = user.oauthAccounts.length;
    if (!hasPassword && oauthCount <= 1) {
      throw new BadRequestException(
        'Cannot disconnect this account. Add a password or link another account first so you can still sign in.',
      );
    }

    if (providerEnum === 'TWITCH') {
      await this.twitchOAuthService.revokeToken(
        oauthAccount.accessToken ?? null,
        oauthAccount.refreshToken ?? undefined,
      );
    }

    await this.prisma.oAuthAccount.delete({
      where: { id: oauthAccount.id },
    });

    return { message: 'Account disconnected successfully' };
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

    return omitSensitiveUserFields(user as unknown as Record<string, unknown>);
  }

  async getAllUsers(
    page: number = 1,
    limit: number = 20,
    filters?: {
      role?: string;
      skillTier?: string;
      search?: string;
      status?: 'active' | 'disabled' | 'pending_deletion' | 'deleted';
      registeredInSeasonId?: string;
    },
  ) {
    const skip = (page - 1) * limit;

    const where: Prisma.UserWhereInput = {};
    if (filters?.registeredInSeasonId?.trim()) {
      const seasonId = filters.registeredInSeasonId.trim();
      where.leagueRegistrations = {
        some: {
          league: {
            OR: [
              { seasonId: seasonId },
              { seasonTier: { seasonId: seasonId } },
            ],
          },
        },
      };
    }
    if (filters?.role) {
      if (filters.role === 'ALL_ADMINS') {
        where.role = { in: ['ADMIN', 'SUPER_ADMIN'] };
      } else {
        where.role = filters.role as 'USER' | 'ADMIN' | 'SUPER_ADMIN';
      }
    }
    if (filters?.status === 'active') {
      where.disabledAt = null;
      where.deletedAt = null;
    } else if (filters?.status === 'disabled') {
      where.disabledAt = { not: null };
      where.deletedAt = null;
    } else if (filters?.status === 'pending_deletion') {
      where.deleteRequestedAt = { not: null };
      where.deletedAt = null;
    } else if (filters?.status === 'deleted') {
      where.deletedAt = { not: null };
    }
    if (filters?.skillTier) {
      where.skillVerifications = {
        some: {
          status: VerificationStatus.APPROVED,
          skillTier: filters.skillTier as 'ELITE' | 'ADVANCED' | 'INTERMEDIATE' | 'BEGINNER',
        },
      };
    }
    if (filters?.search?.trim()) {
      const term = filters.search.trim();
      where.OR = [
        { email: { contains: term, mode: 'insensitive' } },
        { firstName: { contains: term, mode: 'insensitive' } },
        { lastName: { contains: term, mode: 'insensitive' } },
        { profile: { is: { displayName: { contains: term, mode: 'insensitive' } } } },
      ];
    }

    const nextSeason = await this.prisma.season.findFirst({
      where: { status: { in: [SeasonPeriodStatus.DRAFT, SeasonPeriodStatus.ACTIVE] } },
      orderBy: { startDate: 'asc' },
      select: { id: true, name: true },
    });

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip,
        take: limit,
        include: {
          profile: true,
          skillVerifications: {
            where: { status: VerificationStatus.APPROVED },
            orderBy: { reviewedAt: 'desc' },
            take: 1,
          },
          seasonEligibilities: nextSeason
            ? { where: { forSeasonId: nextSeason.id } }
            : false,
          promotionHistory: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { type: true },
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    const data = users.map((u) => {
      const { skillVerifications, promotionHistory, ...rest } = u;
      const seasonEligibilities = (u as { seasonEligibilities?: { skillTier: string; allowedTierTypes: string[] }[] })
        .seasonEligibilities;
      const skillTier = skillVerifications[0]?.skillTier ?? null;
      const nextSeasonEligibility =
        nextSeason && seasonEligibilities?.length
          ? {
              forSeasonId: nextSeason.id,
              forSeasonName: nextSeason.name,
              skillTier: seasonEligibilities[0].skillTier,
              allowedTierTypes: seasonEligibilities[0].allowedTierTypes,
            }
          : null;
      const lastPromotionRelegation =
        promotionHistory?.length ? (promotionHistory[0] as { type: string }).type : null;
      const safeRest = omitSensitiveUserFields(rest as unknown as Record<string, unknown>);
      return {
        ...safeRest,
        skillTier,
        nextSeasonEligibility,
        lastPromotionRelegation,
      };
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

    const activeCodes = await this.gameVersionService.getActiveCodes();
    const gameVersion = dto.gameVersion && activeCodes.includes(dto.gameVersion)
      ? dto.gameVersion
      : (activeCodes[0] ?? 'FC25');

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

    await this.audit.log({
      actorId: adminId,
      action: AuditAction.USER_SKILL_TIER_SET,
      entityType: 'User',
      entityId: userId,
      details: { skillTier: dto.skillTier, gameVersion },
    });

    return this.getProfile(userId);
  }

  async setBulkUserSkillTier(adminId: string, dto: BulkSetUserSkillTierDto) {
    const activeCodes = await this.gameVersionService.getActiveCodes();
    const gameVersion = dto.gameVersion && activeCodes.includes(dto.gameVersion)
      ? dto.gameVersion
      : (activeCodes[0] ?? 'FC25');

    const updatedIds: string[] = [];
    await this.prisma.$transaction(async (tx) => {
      for (const userId of dto.userIds) {
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (!user) {
          continue;
        }
        await tx.skillVerification.create({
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
        updatedIds.push(userId);
      }
    });

    for (const userId of updatedIds) {
      await this.audit.log({
        actorId: adminId,
        action: AuditAction.USER_SKILL_TIER_SET,
        entityType: 'User',
        entityId: userId,
        details: { skillTier: dto.skillTier, gameVersion },
      });
    }

    return { updatedCount: updatedIds.length };
  }

  /**
   * Set disabled state for one or more users. Admin cannot disable self or users with equal/higher role.
   */
  async inviteAdmin(adminId: string, adminRole: UserRole, dto: InviteAdminDto) {
    // Only admins can invite
    if (adminRole !== UserRole.ADMIN && adminRole !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Only admins can invite other admins');
    }

    // Check if email already exists
    const existingUser = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });

    if (existingUser) {
      throw new ConflictException('User with this email already exists');
    }

    // Role hierarchy check
    if (adminRole === UserRole.ADMIN && dto.role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException('Admins cannot invite Super Admins');
    }

    // Generate random password and token
    const randomPassword = crypto.randomBytes(16).toString('hex');
    const hashedPassword = await bcrypt.hash(randomPassword, 10);
    const token = crypto.randomBytes(32).toString('hex');
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
    const tokenExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    // Create user
    const user = await this.prisma.user.create({
      data: {
        email: dto.email,
        password: hashedPassword,
        firstName: dto.firstName,
        lastName: dto.lastName,
        role: dto.role,
        emailVerified: false,
        passwordResetToken: hashedToken,
        passwordResetExpires: tokenExpires,
        profile: {
          create: {
            displayName: `${dto.firstName} ${dto.lastName}`,
          },
        },
      },
    });

    // Send invitation email
    await this.emailService.sendAdminInvitationEmail(dto.email, dto.firstName, token);

    // Log audit
    await this.audit.log({
      actorId: adminId,
      action: AuditAction.USER_ENABLED, // Using USER_ENABLED as a proxy for creation/invite or add a new action type if possible
      entityType: 'User',
      entityId: user.id,
      details: { email: user.email, role: user.role, action: 'INVITE_ADMIN' },
    });

    return { message: 'Invitation sent successfully' };
  }

  async updateUser(adminId: string, adminRole: UserRole, userId: string, dto: UpdateUserDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Role hierarchy checks
    const ROLE_ORDER: Record<UserRole, number> = {
      [UserRole.USER]: 0,
      [UserRole.ADMIN]: 1,
      [UserRole.SUPER_ADMIN]: 2,
    };

    if (user.id !== adminId) {
      if (ROLE_ORDER[user.role] > ROLE_ORDER[adminRole]) {
        throw new ForbiddenException('You cannot edit a user with a higher role');
      }
      if (ROLE_ORDER[user.role] === ROLE_ORDER[adminRole] && adminRole !== UserRole.SUPER_ADMIN) {
         throw new ForbiddenException('You cannot edit a user with the same role');
      }
    }

    if (dto.role) {
      if (ROLE_ORDER[dto.role] > ROLE_ORDER[adminRole]) {
        throw new ForbiddenException('You cannot promote a user to a role higher than yours');
      }
    }

    const updatedUser = await this.prisma.user.update({
      where: { id: userId },
      data: {
        firstName: dto.firstName,
        lastName: dto.lastName,
        role: dto.role,
      },
    });

    // Log audit
    await this.audit.log({
      actorId: adminId,
      action: AuditAction.USER_SKILL_TIER_SET, // Using existing action as proxy for update
      entityType: 'User',
      entityId: user.id,
      details: { ...dto, action: 'UPDATE_USER' },
    });

    return updatedUser;
  }

  async setUsersDisabled(adminId: string, adminRole: UserRole, userIds: string[], disabled: boolean) {
    const ROLE_ORDER: Record<UserRole, number> = {
      [UserRole.USER]: 0,
      [UserRole.ADMIN]: 1,
      [UserRole.SUPER_ADMIN]: 2,
    };

    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, role: true, disabledAt: true },
    });

    const toUpdate: string[] = [];
    for (const u of users) {
      if (u.id === adminId) {
        throw new ForbiddenException('You cannot disable your own account');
      }
      if (ROLE_ORDER[u.role] >= ROLE_ORDER[adminRole]) {
        throw new ForbiddenException(`You cannot ${disabled ? 'disable' : 'enable'} a user with role ${u.role}`);
      }
      const isCurrentlyDisabled = !!u.disabledAt;
      if (disabled && !isCurrentlyDisabled) {
        toUpdate.push(u.id);
      } else if (!disabled && isCurrentlyDisabled) {
        toUpdate.push(u.id);
      }
    }

    if (toUpdate.length === 0) {
      return { updatedCount: 0 };
    }

    await this.prisma.user.updateMany({
      where: { id: { in: toUpdate } },
      data: { disabledAt: disabled ? new Date() : null },
    });

    for (const userId of toUpdate) {
      await this.audit.log({
        actorId: adminId,
        action: disabled ? AuditAction.USER_DISABLED : AuditAction.USER_ENABLED,
        entityType: 'User',
        entityId: userId,
        details: { userId },
      });
    }

    return { updatedCount: toUpdate.length };
  }

  async deleteUsers(adminId: string, adminRole: UserRole, userIds: string[]) {
    const ROLE_ORDER: Record<UserRole, number> = {
      [UserRole.USER]: 0,
      [UserRole.ADMIN]: 1,
      [UserRole.SUPER_ADMIN]: 2,
    };

    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, role: true, email: true },
    });

    const toDelete: string[] = [];
    for (const u of users) {
      if (u.id === adminId) {
        throw new ForbiddenException('You cannot delete your own account');
      }
      if (ROLE_ORDER[u.role] >= ROLE_ORDER[adminRole]) {
        throw new ForbiddenException(`You cannot delete a user with role ${u.role}`);
      }
      toDelete.push(u.id);
    }

    if (toDelete.length === 0) {
      return { deletedCount: 0 };
    }

    await this.prisma.user.deleteMany({
      where: { id: { in: toDelete } },
    });

    for (const userId of toDelete) {
      await this.audit.log({
        actorId: adminId,
        action: AuditAction.USER_DISABLED, // Using USER_DISABLED as proxy for now
        entityType: 'User',
        entityId: userId,
        details: { userId, action: 'DELETE_USER' },
      });
    }

    return { deletedCount: toDelete.length };
  }
}

