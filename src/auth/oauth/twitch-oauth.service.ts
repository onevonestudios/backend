import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';
import { JwtService } from '@nestjs/jwt';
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

  async handleCallback(code: string): Promise<{ accessToken: string; refreshToken: string; user: any }> {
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
    if (oauthAccount) {
      // Update existing account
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
      // Create new user and OAuth account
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

    if (user.disabledAt) {
      throw new UnauthorizedException('Account is disabled');
    }

    // Generate JWT tokens
    const tokens = await this.generateTokens(user.id, user.email || twitchUser.email || '');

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

