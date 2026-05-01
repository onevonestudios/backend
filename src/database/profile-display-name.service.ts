import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { PrismaService } from './prisma.service';

const MAX_DISPLAY_NAME_LEN = 50;

@Injectable()
export class ProfileDisplayNameService {
  constructor(private readonly prisma: PrismaService) {}

  sanitize(raw: string): string {
    const t = raw.trim().replace(/\s/g, '');
    if (!t) return 'User';
    return t.slice(0, MAX_DISPLAY_NAME_LEN);
  }

  /** True if any profile already uses this display name (optionally excluding a user). */
  async isTaken(displayName: string, exceptUserId?: string): Promise<boolean> {
    const name = displayName.trim().slice(0, MAX_DISPLAY_NAME_LEN);
    const row = await this.prisma.profile.findFirst({
      where: {
        displayName: name,
        ...(exceptUserId ? { userId: { not: exceptUserId } } : {}),
      },
      select: { id: true },
    });
    return !!row;
  }

  /**
   * Pick a display name ≤50 chars that is not yet used. Tries `desired` first, then adds short suffixes.
   */
  async allocateUnique(desired: string): Promise<string> {
    const base = this.sanitize(desired);
    let candidate = base;
    for (let attempt = 0; attempt < 80; attempt++) {
      const exists = await this.prisma.profile.findFirst({
        where: { displayName: candidate },
        select: { id: true },
      });
      if (!exists) return candidate;
      const tag = randomBytes(3).toString('hex');
      const suffix = `_${tag}`;
      const room = MAX_DISPLAY_NAME_LEN - suffix.length;
      candidate = (base.slice(0, Math.max(1, room)) + suffix).slice(0, MAX_DISPLAY_NAME_LEN);
    }
    throw new InternalServerErrorException('Could not allocate a unique display name');
  }
}
