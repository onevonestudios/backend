import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { SkillTier } from '@prisma/client';
import axios from 'axios';

interface TwitchTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string[];
  token_type: string;
}

interface TwitchUserResponse {
  id: string;
  login: string;
  display_name: string;
  email?: string;
  profile_image_url?: string;
  created_at: string;
}

@Injectable()
export class TwitchOAuthService {
  private readonly authUrl = 'https://id.twitch.tv/oauth2/authorize';
  private readonly tokenUrl = 'https://id.twitch.tv/oauth2/token';
  private readonly revokeUrl = 'https://id.twitch.tv/oauth2/revoke';
  private readonly userUrl = 'https://api.twitch.tv/helix/users';

  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) {}

  getAuthorizationUrl(state: string): string {
    const { clientId, redirectUri } = this.configService.oauth.twitch;
    if (!clientId) {
      throw new BadRequestException('Twitch OAuth is not configured');
    }

    const scopes = ['user:read:email'];

    return `${this.authUrl}?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri as string)}&response_type=code&scope=${scopes.join('+')}&state=${state}`;
  }

  async handleCallback(code: string, linkUserId?: string): Promise<{ accessToken: string; refreshToken: string; user: any }> {
    const { clientId, clientSecret, redirectUri } = this.configService.oauth.twitch;
    if (!clientId || !clientSecret) {
      throw new BadRequestException('Twitch OAuth is not configured');
    }

    // Exchange code for access token
    const tokenResponse = await axios.post<TwitchTokenResponse>(
      this.tokenUrl,
      {
        client_id: clientId,
        client_secret: clientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      },
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      },
    );

    const { access_token, refresh_token, expires_in } = tokenResponse.data;

    // Get user information
    const userResponse = await axios.get<{ data: TwitchUserResponse[] }>(
      this.userUrl,
      {
        headers: {
          Authorization: `Bearer ${access_token}`,
          'Client-Id': clientId,
        },
      },
    );

    const twitchUser = userResponse.data.data[0];
    if (!twitchUser) {
      throw new BadRequestException('Failed to fetch Twitch user information');
    }

    // Find or create user
    let oauthAccount = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerId: {
          provider: 'TWITCH',
          providerId: twitchUser.id,
        },
      },
      include: { user: { include: { profile: true } } },
    });

    let user;
    if (linkUserId) {
      // Linking flow: must link to linkUserId only; reject if already linked to another user
      if (oauthAccount) {
        if (oauthAccount.userId !== linkUserId) {
          throw new BadRequestException('This Twitch account is already linked to another user');
        }
        oauthAccount = await this.prisma.oAuthAccount.update({
          where: { id: oauthAccount.id },
          data: {
            email: twitchUser.email,
            username: twitchUser.login,
            displayName: twitchUser.display_name,
            avatarUrl: twitchUser.profile_image_url,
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
        // Link new Twitch account to the current user
        const linkUser = await this.prisma.user.findUnique({
          where: { id: linkUserId },
          include: { profile: true },
        });
        if (!linkUser) {
          throw new UnauthorizedException('User not found');
        }
        await this.prisma.oAuthAccount.create({
          data: {
            provider: 'TWITCH',
            providerId: twitchUser.id,
            userId: linkUserId,
            email: twitchUser.email,
            username: twitchUser.login,
            displayName: twitchUser.display_name,
            avatarUrl: twitchUser.profile_image_url,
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
      // Update existing account (login flow)
      oauthAccount = await this.prisma.oAuthAccount.update({
        where: { id: oauthAccount.id },
        data: {
          email: twitchUser.email,
          username: twitchUser.login,
          displayName: twitchUser.display_name,
          avatarUrl: twitchUser.profile_image_url,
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
      // No Twitch OAuth account: link to existing user by email or create new user
      const existingUser =
        twitchUser.email &&
        (await this.prisma.user.findUnique({
          where: { email: twitchUser.email },
          include: { profile: true },
        }));

      if (existingUser) {
        await this.prisma.oAuthAccount.create({
          data: {
            provider: 'TWITCH',
            providerId: twitchUser.id,
            userId: existingUser.id,
            email: twitchUser.email,
            username: twitchUser.login,
            displayName: twitchUser.display_name,
            avatarUrl: twitchUser.profile_image_url,
            accessToken: access_token,
            refreshToken: refresh_token,
            tokenExpiresAt: expires_in
              ? new Date(Date.now() + expires_in * 1000)
              : null,
          },
        });
        user = existingUser;
      } else {
        user = await this.prisma.user.create({
          data: {
            email: twitchUser.email,
            emailVerified: !!twitchUser.email,
            oauthAccounts: {
              create: {
                provider: 'TWITCH',
                providerId: twitchUser.id,
                email: twitchUser.email,
                username: twitchUser.login,
                displayName: twitchUser.display_name,
                avatarUrl: twitchUser.profile_image_url,
                accessToken: access_token,
                refreshToken: refresh_token,
                tokenExpiresAt: expires_in
                  ? new Date(Date.now() + expires_in * 1000)
                  : null,
              },
            },
            profile: {
              create: {
                displayName: twitchUser.display_name,
                avatarUrl: twitchUser.profile_image_url,
              },
            },
          },
          include: { profile: true },
        });
      }
    }

    if (user.disabledAt) {
      throw new UnauthorizedException('Account is disabled');
    }
    if ((user as { deletedAt?: Date | null }).deletedAt) {
      throw new UnauthorizedException('Account has been deleted');
    }

    await this.ensureDefaultBeginnerTier(user.id);

    // Generate JWT tokens
    const tokens = await this.generateTokens(
      user.id,
      user.email || twitchUser.email || '',
    );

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

  /**
   * Ensure the user has an approved skill tier; if not, assign default BEGINNER
   * so OAuth sign-ups (and linked users without a tier) show as Beginner, not Unranked.
   */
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

  /**
   * Revoke the Twitch OAuth token so the app is removed from the user's
   * "Connected accounts" on Twitch. If the access token is expired, uses the
   * refresh token to get a new one and revokes that.
   */
  async revokeToken(accessToken: string | null, refreshToken?: string | null): Promise<void> {
    const { clientId, clientSecret } = this.configService.oauth.twitch;
    if (!clientId) {
      return;
    }

    const doRevoke = async (token: string): Promise<boolean> => {
      try {
        const res = await axios.post(
          this.revokeUrl,
          new URLSearchParams({ client_id: clientId, token }).toString(),
          {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            validateStatus: () => true,
          },
        );
        return res.status === 200;
      } catch {
        return false;
      }
    };

    if (accessToken && (await doRevoke(accessToken))) {
      return;
    }

    if (refreshToken && clientSecret) {
      try {
        const refreshRes = await axios.post<TwitchTokenResponse>(
          this.tokenUrl,
          new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
          }).toString(),
          {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          },
        );
        const newAccessToken = refreshRes.data.access_token;
        await doRevoke(newAccessToken);
      } catch {
        // Refresh or revoke failed; still allow local unlink
      }
    }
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

