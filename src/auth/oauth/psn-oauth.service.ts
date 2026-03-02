import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { SkillTier } from '@prisma/client';
import axios from 'axios';

interface PSNTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
  token_type: string;
}

interface PSNUserResponse {
  accountId: string;
  onlineId: string;
  displayName?: string;
  email?: string;
  avatarUrl?: string;
  country?: string;
  language?: string;
}

@Injectable()
export class PSNOAuthService {
  // PlayStation Network OAuth endpoints
  // Note: These URLs may need to be updated based on your PSN API access
  private readonly authUrl = 'https://auth.api.sonyentertainmentnetwork.com/2.0/oauth/authorize';
  private readonly tokenUrl = 'https://auth.api.sonyentertainmentnetwork.com/2.0/oauth/token';
  private readonly userUrl = 'https://us-prof.np.community.playstation.net/userProfile/v1/users/me/profile2';

  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) {}

  getAuthorizationUrl(state: string): string {
    const { clientId } = this.configService.oauth.psn;
    if (!clientId) {
      throw new BadRequestException('PSN OAuth is not configured');
    }

    const redirectUri = `${this.configService.app.frontendUrl}/auth/psn/callback`;
    const scopes = ['psn:s2s', 'kamaji:get_account_hash', 'user:account:get'];

    return `${this.authUrl}?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scopes.join('+')}&state=${state}`;
  }

  async handleCallback(code: string, linkUserId?: string): Promise<{ accessToken: string; refreshToken: string; user: any }> {
    const { clientId, clientSecret } = this.configService.oauth.psn;
    if (!clientId || !clientSecret) {
      throw new BadRequestException('PSN OAuth is not configured');
    }

    const redirectUri = `${this.configService.app.frontendUrl}/auth/psn/callback`;

    // Exchange code for access token
    let tokenResponse: axios.AxiosResponse<PSNTokenResponse>;
    try {
      tokenResponse = await axios.post<PSNTokenResponse>(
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
    } catch (error) {
      throw new BadRequestException('Failed to exchange PSN authorization code for token');
    }

    const { access_token, refresh_token, expires_in } = tokenResponse.data;

    // Get user information
    let psnUser: PSNUserResponse;
    try {
      const userResponse = await axios.get<PSNUserResponse>(
        this.userUrl,
        {
          headers: {
            Authorization: `Bearer ${access_token}`,
          },
        },
      );
      psnUser = userResponse.data;
    } catch (error) {
      // Fallback: use basic info from token if user endpoint fails
      throw new BadRequestException('Failed to fetch PSN user information');
    }

    const providerId = psnUser.accountId || psnUser.onlineId || '';
    const email = psnUser.email;
    const displayName = psnUser.displayName || psnUser.onlineId || 'PSN User';
    const avatarUrl = psnUser.avatarUrl;

    if (!providerId) {
      throw new BadRequestException('Invalid PSN user data');
    }

    let oauthAccount = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerId: {
          provider: 'PSN',
          providerId,
        },
      },
      include: { user: { include: { profile: true } } },
    });

    let user;
    if (linkUserId) {
      if (oauthAccount) {
        if (oauthAccount.userId !== linkUserId) {
          throw new BadRequestException('This PlayStation Network account is already linked to another user');
        }
        oauthAccount = await this.prisma.oAuthAccount.update({
          where: { id: oauthAccount.id },
          data: {
            email,
            username: psnUser.onlineId,
            displayName,
            avatarUrl,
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
            provider: 'PSN',
            providerId,
            userId: linkUserId,
            email,
            username: psnUser.onlineId,
            displayName,
            avatarUrl,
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
          username: psnUser.onlineId,
          displayName,
          avatarUrl,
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
              provider: 'PSN',
              providerId,
              email,
              username: psnUser.onlineId,
              displayName,
              avatarUrl,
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
              avatarUrl,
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


