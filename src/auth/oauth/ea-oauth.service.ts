import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { SkillTier } from '@prisma/client';
import axios from 'axios';

interface EATokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  token_type: string;
  scope?: string;
}

interface EAUserResponse {
  pid: {
    pidId: string;
    email: {
      email: string;
    };
  };
  displayName?: string;
  firstName?: string;
  lastName?: string;
}

@Injectable()
export class EAOAuthService {
  // EA uses Epic Games OAuth infrastructure
  private readonly authUrl = 'https://www.ea.com/connect/authorize';
  private readonly tokenUrl = 'https://api.origin.com/auth/oauth2/token';
  private readonly userUrl = 'https://api.origin.com/users/me';

  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) {}

  getAuthorizationUrl(state: string): string {
    const { clientId } = this.configService.oauth.ea;
    if (!clientId) {
      throw new BadRequestException('EA OAuth is not configured');
    }

    const redirectUri = `${this.configService.app.frontendUrl}/auth/ea/callback`;
    const scopes = ['basic.identity', 'basic.profile'];

    return `${this.authUrl}?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scopes.join('+')}&state=${state}`;
  }

  async handleCallback(code: string, linkUserId?: string): Promise<{ accessToken: string; refreshToken: string; user: any }> {
    const { clientId, clientSecret } = this.configService.oauth.ea;
    if (!clientId || !clientSecret) {
      throw new BadRequestException('EA OAuth is not configured');
    }

    const redirectUri = `${this.configService.app.frontendUrl}/auth/ea/callback`;

    // Exchange code for access token
    const tokenResponse = await axios.post<EATokenResponse>(
      this.tokenUrl,
      new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }),
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      },
    );

    const { access_token, refresh_token, expires_in } = tokenResponse.data;

    // Get user information
    let eaUser: EAUserResponse;
    try {
      const userResponse = await axios.get<EAUserResponse>(
        this.userUrl,
        {
          headers: {
            Authorization: `Bearer ${access_token}`,
          },
        },
      );
      eaUser = userResponse.data;
    } catch (error) {
      // Fallback: use basic info from token if user endpoint fails
      throw new BadRequestException('Failed to fetch EA user information');
    }

    const providerId = eaUser.pid?.pidId || '';
    const email = eaUser.pid?.email?.email;
    const displayName = eaUser.displayName || `${eaUser.firstName || ''} ${eaUser.lastName || ''}`.trim() || 'EA User';

    if (!providerId) {
      throw new BadRequestException('Invalid EA user data');
    }

    let oauthAccount = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerId: {
          provider: 'EA',
          providerId,
        },
      },
      include: { user: { include: { profile: true } } },
    });

    let user;
    if (linkUserId) {
      if (oauthAccount) {
        if (oauthAccount.userId !== linkUserId) {
          throw new BadRequestException('This EA account is already linked to another user');
        }
        oauthAccount = await this.prisma.oAuthAccount.update({
          where: { id: oauthAccount.id },
          data: {
            email,
            displayName,
            accessToken: access_token,
            refreshToken: refresh_token,
            tokenExpiresAt: expires_in
              ? new Date(Date.now() + expires_in * 1000)
              : null,
          },
          include: { user: { include: { profile: true } } },
        });
        user = oauthAccount.user;
      } else {
        const linkUser = await this.prisma.user.findUnique({
          where: { id: linkUserId },
          include: { profile: true },
        });
        if (!linkUser) {
          throw new UnauthorizedException('User not found');
        }
        await this.prisma.oAuthAccount.create({
          data: {
            provider: 'EA',
            providerId,
            userId: linkUserId,
            email,
            displayName,
            accessToken: access_token,
            refreshToken: refresh_token,
            tokenExpiresAt: expires_in
              ? new Date(Date.now() + expires_in * 1000)
              : null,
          },
        });
        user = linkUser;
      }
    } else if (oauthAccount) {
      oauthAccount = await this.prisma.oAuthAccount.update({
        where: { id: oauthAccount.id },
        data: {
          email,
          displayName,
          accessToken: access_token,
          refreshToken: refresh_token,
          tokenExpiresAt: expires_in
            ? new Date(Date.now() + expires_in * 1000)
            : null,
        },
        include: { user: { include: { profile: true } } },
      });
      user = oauthAccount.user;
    } else {
      user = await this.prisma.user.create({
        data: {
          email,
          emailVerified: !!email,
          oauthAccounts: {
            create: {
              provider: 'EA',
              providerId,
              email,
              displayName,
              accessToken: access_token,
              refreshToken: refresh_token,
              tokenExpiresAt: expires_in
                ? new Date(Date.now() + expires_in * 1000)
                : null,
            },
          },
          profile: {
            create: {
              displayName,
            },
          },
        },
        include: { profile: true },
      });
    }

    if (user.disabledAt) {
      throw new UnauthorizedException('Account is disabled');
    }
    if ((user as { deletedAt?: Date | null }).deletedAt) {
      throw new UnauthorizedException('Account has been deleted');
    }

    await this.ensureDefaultBeginnerTier(user.id);

    // Generate JWT tokens
    const tokens = await this.generateTokens(user.id, user.email || email || '');

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.profile?.displayName,
        role: user.role,
        emailVerified: user.emailVerified,
      },
    };
  }

  private async ensureDefaultBeginnerTier(userId: string): Promise<void> {
    const hasTier = await this.prisma.skillVerification.findFirst({
      where: { userId, status: 'APPROVED', skillTier: { not: null } },
      select: { id: true },
    });
    if (hasTier) {
      return;
    }
    const activeGameVersion = await this.prisma.gameVersion.findFirst({
      where: { isActive: true },
      orderBy: { order: 'asc' },
    });
    const gameVersion = activeGameVersion?.code ?? 'FC25';
    await this.prisma.skillVerification.create({
      data: {
        userId,
        gameVersion,
        screenshotUrl: 'default-beginner',
        status: 'APPROVED',
        skillTier: SkillTier.BEGINNER,
        adminNotes: 'Default tier for OAuth sign-up / verified users.',
        reviewedAt: new Date(),
      },
    });
  }

  private async generateTokens(userId: string, email: string) {
    const payload = { sub: userId, email };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: this.configService.jwt.secret,
        expiresIn: this.configService.jwt.expiration as any,
      }),
      this.jwtService.signAsync(payload, {
        secret: this.configService.jwt.refreshSecret,
        expiresIn: this.configService.jwt.refreshExpiration as any,
      }),
    ]);

    return { accessToken, refreshToken };
  }
}

