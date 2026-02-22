import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CreateAnnouncementDto } from './dto/create-announcement.dto';
import { AnnouncementScope, AuditAction } from '@prisma/client';

@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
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

  /** For dashboard: global announcements + optionally league-specific when leagueId provided */
  async findForUser(options?: { leagueId?: string }) {
    const now = new Date();
    const scopeOr: { scope: AnnouncementScope; leagueId?: string }[] = options?.leagueId
      ? [{ scope: AnnouncementScope.GLOBAL }, { scope: AnnouncementScope.LEAGUE, leagueId: options.leagueId }]
      : [{ scope: AnnouncementScope.GLOBAL }];

    const announcements = await this.prisma.announcement.findMany({
      where: {
        AND: [
          { OR: scopeOr },
          { OR: [{ activeUntil: null }, { activeUntil: { gt: now } }] },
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

  /** For league page: global + this league's announcements */
  async findForLeague(leagueId: string) {
    const now = new Date();
    return this.prisma.announcement.findMany({
      where: {
        OR: [
          { scope: 'GLOBAL' },
          { scope: 'LEAGUE', leagueId },
        ],
        AND: [
          { OR: [{ activeUntil: null }, { activeUntil: { gt: now } }] },
        ],
      },
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
      take: 15,
      include: {
        league: { select: { id: true, name: true } },
      },
    });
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
