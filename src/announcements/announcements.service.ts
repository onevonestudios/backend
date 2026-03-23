import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { FollowsService } from '../follows/follows.service';
import { CreateAnnouncementDto } from './dto/create-announcement.dto';
import { UpdateAnnouncementDto } from './dto/update-announcement.dto';
import { AnnouncementScope, AuditAction, NotificationType, RegistrationStatus } from '@prisma/client';

@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly followsService: FollowsService,
  ) {}

  async create(dto: CreateAnnouncementDto, createdById: string) {
    if (dto.scope === 'LEAGUE' && !dto.leagueId) {
      throw new BadRequestException('leagueId is required when scope is LEAGUE');
    }
    if (dto.scope === 'GLOBAL' && dto.leagueId) {
      throw new BadRequestException('leagueId must be null when scope is GLOBAL');
    }

    const activeUntil = dto.activeUntil ? new Date(dto.activeUntil) : null;

    const announcement = await this.prisma.announcement.create({
      data: {
        title: dto.title,
        body: dto.body,
        scope: dto.scope as AnnouncementScope,
        leagueId: dto.leagueId ?? null,
        createdById,
        pinned: dto.pinned ?? false,
        activeUntil,
      },
      include: {
        league: { select: { id: true, name: true } },
        creator: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
      },
    });

    await this.audit.log({
      actorId: createdById,
      action: AuditAction.ANNOUNCEMENT_CREATED,
      entityType: 'Announcement',
      entityId: announcement.id,
      details: { title: dto.title, scope: dto.scope, leagueId: dto.leagueId },
    });

    // Send notifications for league announcements
    if (dto.scope === 'LEAGUE' && dto.leagueId) {
      const registrations = await this.prisma.leagueRegistration.findMany({
        where: {
          leagueId: dto.leagueId,
          status: RegistrationStatus.APPROVED,
        },
        select: { userId: true },
      });

      const league = await this.prisma.league.findUnique({
        where: { id: dto.leagueId },
        select: { name: true },
      });

      if (league) {
        const followerIds = await this.followsService.getFollowerIdsForLeague(dto.leagueId);
        const recipientIds = Array.from(
          new Set([...registrations.map((reg) => reg.userId), ...followerIds]),
        );

        await Promise.all(
          recipientIds.map((userId) =>
            this.notifications.create({
              userId,
              type: NotificationType.ANNOUNCEMENT,
              title: `New Announcement: ${league.name}`,
              body: dto.title,
              linkUrl: `/league/${dto.leagueId}`,
              metadata: { announcementId: announcement.id },
            })
          )
        );
      }
    }

    return announcement;
  }

  async update(id: string, dto: UpdateAnnouncementDto, actorId: string) {
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException('Announcement not found');
    }
    if (dto.scope === 'LEAGUE' && dto.leagueId === undefined && existing.scope === 'LEAGUE' && !existing.leagueId) {
      throw new BadRequestException('leagueId is required when scope is LEAGUE');
    }
    if (dto.scope === 'GLOBAL' && (dto.leagueId !== undefined && dto.leagueId !== null)) {
      throw new BadRequestException('leagueId must be null when scope is GLOBAL');
    }
    const scope = dto.scope ?? existing.scope;
    const leagueId = dto.leagueId !== undefined ? dto.leagueId : existing.leagueId;
    if (scope === 'LEAGUE' && !leagueId) {
      throw new BadRequestException('leagueId is required when scope is LEAGUE');
    }

    const activeUntil = dto.activeUntil !== undefined
      ? (dto.activeUntil ? new Date(dto.activeUntil) : null)
      : existing.activeUntil;

    const announcement = await this.prisma.announcement.update({
      where: { id },
      data: {
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.body !== undefined && { body: dto.body }),
        ...(dto.scope !== undefined && { scope: dto.scope as AnnouncementScope }),
        ...(dto.leagueId !== undefined && { leagueId }),
        ...(dto.pinned !== undefined && { pinned: dto.pinned }),
        activeUntil,
      },
      include: {
        league: { select: { id: true, name: true } },
        creator: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
      },
    });

    await this.audit.log({
      actorId,
      action: 'ANNOUNCEMENT_UPDATED' as AuditAction,
      entityType: 'Announcement',
      entityId: announcement.id,
      details: { title: announcement.title, scope: announcement.scope, leagueId: announcement.leagueId },
    });

    return announcement;
  }

  async findAllAdmin(leagueId?: string, scope?: AnnouncementScope) {
    const where: { leagueId?: string; scope?: AnnouncementScope } = {};
    if (leagueId) where.leagueId = leagueId;
    if (scope) where.scope = scope;

    return this.prisma.announcement.findMany({
      where,
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
      include: {
        league: { select: { id: true, name: true } },
        creator: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
      },
    });
  }

  /** For dashboard: global announcements + optionally league-specific when leagueId provided. Excludes user-dismissed. */
  async findForUser(options?: { leagueId?: string; userId?: string }) {
    const now = new Date();
    const scopeOr: { scope: AnnouncementScope; leagueId?: string }[] = options?.leagueId
      ? [{ scope: AnnouncementScope.GLOBAL }, { scope: AnnouncementScope.LEAGUE, leagueId: options.leagueId }]
      : [{ scope: AnnouncementScope.GLOBAL }];

    const dismissedIds = options?.userId
      ? (await this.prisma.announcementDismissal.findMany({
          where: { userId: options.userId },
          select: { announcementId: true },
        })).map((d) => d.announcementId)
      : [];

    const announcements = await this.prisma.announcement.findMany({
      where: {
        AND: [
          { OR: scopeOr },
          { OR: [{ activeUntil: null }, { activeUntil: { gt: now } }] },
          ...(dismissedIds.length > 0 ? [{ id: { notIn: dismissedIds } }] : []),
        ],
      },
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
      take: 20,
      include: {
        league: { select: { id: true, name: true } },
      },
    });

    return announcements;
  }

  /** For league page: only this league's announcements. Excludes user-dismissed. */
  async findForLeague(leagueId: string, userId?: string) {
    const now = new Date();

    const dismissedIds = userId
      ? (await this.prisma.announcementDismissal.findMany({
          where: { userId },
          select: { announcementId: true },
        })).map((d) => d.announcementId)
      : [];

    return this.prisma.announcement.findMany({
      where: {
        scope: 'LEAGUE',
        leagueId,
        AND: [
          { OR: [{ activeUntil: null }, { activeUntil: { gt: now } }] },
          ...(dismissedIds.length > 0 ? [{ id: { notIn: dismissedIds } }] : []),
        ],
      },
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
      take: 15,
      include: {
        league: { select: { id: true, name: true } },
      },
    });
  }

  async dismiss(announcementId: string, userId: string) {
    const existing = await this.prisma.announcement.findUnique({ where: { id: announcementId } });
    if (!existing) {
      throw new NotFoundException('Announcement not found');
    }
    await this.prisma.announcementDismissal.upsert({
      where: {
        userId_announcementId: { userId, announcementId },
      },
      create: { userId, announcementId },
      update: {},
    });
    return { success: true };
  }

  async delete(id: string, actorId?: string) {
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) {
      throw new NotFoundException('Announcement not found');
    }
    await this.prisma.announcement.delete({ where: { id } });
    if (actorId) {
      await this.audit.log({
        actorId,
        action: AuditAction.ANNOUNCEMENT_DELETED,
        entityType: 'Announcement',
        entityId: id,
        details: { title: existing.title },
      });
    }
    return { success: true };
  }
}
