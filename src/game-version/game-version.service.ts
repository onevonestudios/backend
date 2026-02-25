import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';

@Injectable()
export class GameVersionService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(activeOnly = false) {
    return this.prisma.gameVersion.findMany({
      where: activeOnly ? { isActive: true } : undefined,
      orderBy: [{ order: 'asc' }, { code: 'asc' }],
    });
  }

  async getActiveCodes(): Promise<string[]> {
    const rows = await this.prisma.gameVersion.findMany({
      where: { isActive: true },
      orderBy: [{ order: 'asc' }, { code: 'asc' }],
      select: { code: true },
    });
    return rows.map((r) => r.code);
  }

  async findById(id: string) {
    const row = await this.prisma.gameVersion.findUnique({
      where: { id },
    });
    if (!row) {
      throw new NotFoundException('Game version not found');
    }
    return row;
  }

  async findByCode(code: string) {
    return this.prisma.gameVersion.findUnique({
      where: { code },
    });
  }

  async isActiveCode(code: string): Promise<boolean> {
    const row = await this.prisma.gameVersion.findUnique({
      where: { code },
      select: { isActive: true },
    });
    return row?.isActive ?? false;
  }

  async create(dto: { code: string; name: string; order?: number }) {
    const existing = await this.prisma.gameVersion.findUnique({
      where: { code: dto.code.toUpperCase() },
    });
    if (existing) {
      throw new ConflictException(`Game version with code "${dto.code}" already exists`);
    }
    const code = dto.code.toUpperCase();
    const maxOrder = await this.prisma.gameVersion
      .aggregate({ _max: { order: true } })
      .then((r) => (r._max.order ?? -1) + 1);
    const order = dto.order ?? maxOrder;
    return this.prisma.gameVersion.create({
      data: {
        code,
        name: dto.name,
        order,
        isActive: true,
      },
    });
  }

  async update(id: string, dto: { name?: string; order?: number; isActive?: boolean }) {
    await this.findById(id);
    if (dto.isActive === false) {
      const activeCount = await this.prisma.gameVersion.count({
        where: { isActive: true },
      });
      const current = await this.prisma.gameVersion.findUnique({
        where: { id },
        select: { isActive: true, code: true },
      });
      if (current?.isActive && activeCount <= 1) {
        throw new BadRequestException(
          'Cannot deactivate the last active game version. At least one must remain active.',
        );
      }
      await this.prisma.profile.updateMany({
        where: { preferredGameVersion: current?.code ?? '' },
        data: { preferredGameVersion: null },
      });
    }
    return this.prisma.gameVersion.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.order !== undefined && { order: dto.order }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
    });
  }
}
