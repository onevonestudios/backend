import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { AuditAction, Prisma } from '@prisma/client';

export interface CreateAuditLogDto {
  actorId: string;
  action: AuditAction;
  entityType?: string | null;
  entityId?: string | null;
  details?: Record<string, unknown> | null;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async log(dto: CreateAuditLogDto) {
    return this.prisma.auditLog.create({
      data: {
        actorId: dto.actorId,
        action: dto.action,
        entityType: dto.entityType ?? null,
        entityId: dto.entityId ?? null,
        details: (dto.details ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  }

  async findAll(filters: {
    actorId?: string;
    action?: AuditAction;
    dateFrom?: Date;
    dateTo?: Date;
    limit?: number;
    offset?: number;
  }) {
    const where: { actorId?: string; action?: AuditAction; createdAt?: { gte?: Date; lte?: Date } } = {};
    if (filters.actorId) where.actorId = filters.actorId;
    if (filters.action) where.action = filters.action;
    if (filters.dateFrom || filters.dateTo) {
      where.createdAt = {};
      if (filters.dateFrom) where.createdAt.gte = filters.dateFrom;
      if (filters.dateTo) where.createdAt.lte = filters.dateTo;
    }

    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: filters.limit ?? 50,
        skip: filters.offset ?? 0,
        include: {
          actor: {
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              profile: { select: { displayName: true } },
            },
          },
        },
      }),
      this.prisma.auditLog.count({ where }),
    ]);

    const data = items.map((item) => {
      const a = item.actor;
      const actorDisplayName =
        [a?.firstName, a?.lastName].filter(Boolean).join(' ').trim() ||
        a?.profile?.displayName?.trim() ||
        a?.email ||
        item.actorId;
      return { ...item, actorDisplayName };
    });

    return { data, total };
  }

  async findById(id: string) {
    const item = await this.prisma.auditLog.findUnique({
      where: { id },
      include: {
        actor: {
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            profile: { select: { displayName: true } },
          },
        },
      },
    });
    if (!item) {
      throw new NotFoundException('Audit log not found');
    }
    const a = item.actor;
    const actorDisplayName =
      [a?.firstName, a?.lastName].filter(Boolean).join(' ').trim() ||
      a?.profile?.displayName?.trim() ||
      a?.email ||
      item.actorId;
    return { ...item, actorDisplayName };
  }
}
