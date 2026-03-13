import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

@Injectable()
export class DivisionService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(activeOnly = false) {
    return this.prisma.division.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: [{ order: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { leagues: true } } },
    });
  }

  async findById(id: string) {
    const division = await this.prisma.division.findUnique({
      where: { id },
      include: { _count: { select: { leagues: true } } },
    });

    if (!division) {
      throw new NotFoundException('Division not found');
    }

    return division;
  }

  async create(dto: { name: string; description?: string | null; order?: number }) {
    const name = dto.name.trim();
    const description = dto.description?.trim() ? dto.description.trim() : null;

    const existing = await this.prisma.division.findFirst({
      where: {
        name: {
          equals: name,
          mode: 'insensitive',
        },
      },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException(`Division "${name}" already exists`);
    }

    const maxOrder = await this.prisma.division
      .aggregate({ _max: { order: true } })
      .then((result) => (result._max.order ?? -1) + 1);

    return this.prisma.division.create({
      data: {
        name,
        description,
        order: dto.order ?? maxOrder,
        isActive: true,
      },
      include: { _count: { select: { leagues: true } } },
    });
  }

  async update(
    id: string,
    dto: {
      name?: string;
      description?: string | null;
      order?: number;
      isActive?: boolean;
    },
  ) {
    const current = await this.findById(id);

    if (dto.isActive === false && current.isActive) {
      const activeCount = await this.prisma.division.count({
        where: { isActive: true },
      });

      if (activeCount <= 1) {
        throw new BadRequestException(
          'Cannot deactivate the last active division. At least one must remain active.',
        );
      }
    }

    const nextName = dto.name?.trim();

    if (nextName !== undefined && nextName !== current.name) {
      if (current._count.leagues > 0) {
        throw new BadRequestException(
          'Cannot rename a division that already has leagues. Create a new division instead.',
        );
      }

      const existing = await this.prisma.division.findFirst({
        where: {
          id: { not: id },
          name: {
            equals: nextName,
            mode: 'insensitive',
          },
        },
        select: { id: true },
      });

      if (existing) {
        throw new ConflictException(`Division "${nextName}" already exists`);
      }
    }

    return this.prisma.division.update({
      where: { id },
      data: {
        ...(nextName !== undefined && { name: nextName }),
        ...(dto.description !== undefined && {
          description: dto.description?.trim() ? dto.description.trim() : null,
        }),
        ...(dto.order !== undefined && { order: dto.order }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
      include: { _count: { select: { leagues: true } } },
    });
  }
}
