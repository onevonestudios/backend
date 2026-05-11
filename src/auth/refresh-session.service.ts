import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'crypto';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';

@Injectable()
export class RefreshSessionService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private configService: ConfigService,
  ) {}

  async issueNewSession(userId: string, email: string): Promise<{ accessToken: string; refreshToken: string }> {
    const familyId = randomUUID();
    const jti = randomUUID();
    await this.prisma.refreshTokenFamily.create({
      data: {
        id: familyId,
        userId,
        currentJti: jti,
      },
    });
    return this.signPair(userId, email, familyId, jti);
  }

  async signPair(
    userId: string,
    email: string,
    fam: string,
    refreshJti: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const accessPayload = { sub: userId, email, fam };
    const refreshPayload = { sub: userId, email, fam, jti: refreshJti };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: this.configService.jwt.secret,
        expiresIn: this.configService.jwt.expiration as any,
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: this.configService.jwt.refreshSecret,
        expiresIn: this.configService.jwt.refreshExpiration as any,
      }),
    ]);

    return { accessToken, refreshToken };
  }

  async revokeFamily(userId: string, familyId: string): Promise<void> {
    await this.prisma.refreshTokenFamily.updateMany({
      where: { id: familyId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.prisma.refreshTokenFamily.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Revoke token family from a refresh JWT string (e.g. cookie logout without access token). */
  async revokeByRefreshTokenString(refreshToken: string): Promise<void> {
    let payload: { sub?: string; fam?: string };
    try {
      payload = await this.jwtService.verifyAsync(refreshToken, {
        secret: this.configService.jwt.refreshSecret,
      });
    } catch {
      return;
    }
    if (!payload.sub || !payload.fam) {
      return;
    }
    await this.revokeFamily(payload.sub, payload.fam);
  }
}
