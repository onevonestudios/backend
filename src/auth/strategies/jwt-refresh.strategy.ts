import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import type { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { REFRESH_TOKEN_COOKIE_NAME } from '../auth-cookies.util';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class JwtRefreshStrategy extends PassportStrategy(Strategy, 'jwt-refresh') {
  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (req: Request) => req?.cookies?.[REFRESH_TOKEN_COOKIE_NAME] ?? null,
        ExtractJwt.fromBodyField('refreshToken'),
      ]),
      ignoreExpiration: false,
      secretOrKey: configService.jwt.refreshSecret,
    });
  }

  async validate(payload: { sub: string; email: string; jti?: string; fam?: string }) {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.disabledAt) {
      throw new UnauthorizedException('Account is disabled');
    }

    const deletedAt = (user as { deletedAt?: Date | null }).deletedAt;
    if (deletedAt) {
      throw new UnauthorizedException('Account has been deleted');
    }

    return user;
  }
}

