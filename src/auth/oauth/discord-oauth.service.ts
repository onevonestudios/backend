import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';
import { JwtService } from '@nestjs/jwt';
import axios from 'axios';

interface DiscordTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
  token_type: string;
}

interface DiscordUserResponse {
  id: string;
  username: string;
  discriminator: string;
  global_name?: string;
  email?: string;
  avatar?: string;
  verified?: boolean;
}

@Injectable()
export class DiscordOAuthService {
  private readonly authUrl = 'https://discord.com/api/oauth2/authorize';
  private readonly tokenUrl = 'https://discord.com/api/oauth2/token';
  private readonly userUrl = 'https://discord.com/api/users/@me';

  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
    private jwtService: JwtService,
  ) {}

  getAuthorizationUrl(state: string): string {
    const { clientId } = this.configService.oauth.discord;
    if (!clientId) {
      throw new BadRequestException('Discord OAuth is not configured');
    }

    const redirectUri = `${this.configService.app.frontendUrl}/auth/discord/callback`;
    const scopes = ['identify', 'email'];

    return `${this.authUrl}?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scopes.join('+')}&state=${state}`;
  }

  async handleCallback(code: string): Promise<{ accessToken: string; refreshToken: string; user: any }> {
    const { clientId, clientSecret } = this.configService.oauth.discord;
    if (!clientId || !clientSecret) {
      throw new BadRequestException('Discord OAuth is not configured');
    }

    const redirectUri = `${this.configService.app.frontendUrl}/auth/discord/callback`;

    // Exchange code for access token
    const tokenResponse = await axios.post<DiscordTokenResponse>(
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

    console.log('tokenResponse', tokenResponse.data);

    const { access_token, refresh_token, expires_in } = tokenResponse.data;

    console.log('access_token', access_token);

    // Get user information
    const userResponse = await axios.get<DiscordUserResponse>(
      this.userUrl,
      {
        headers: {
          Authorization: `Bearer ${access_token}`,
        },
      },
    );

    const discordUser = userResponse.data;
    const displayName = discordUser.global_name || `${discordUser.username}#${discordUser.discriminator}`;
    const avatarUrl = discordUser.avatar
      ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png`
      : null;

    // Find or create user
    let oauthAccount = await (this.prisma as any).oAuthAccount.findUnique({
      where: {
        provider_providerId: {
          provider: 'DISCORD',
          providerId: discordUser.id,
        },
      },
      include: { user: { include: { profile: true } } },
    });

    let user;
    if (oauthAccount) {
      // Update existing account
      oauthAccount = await (this.prisma as any).oAuthAccount.update({
        where: { id: oauthAccount.id },
        data: {
          email: discordUser.email,
          username: discordUser.username,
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
      // Create new user and OAuth account
      user = await (this.prisma as any).user.create({
        data: {
          email: discordUser.email,
          emailVerified: discordUser.verified || false,
          oauthAccounts: {
            create: {
              provider: 'DISCORD',
              providerId: discordUser.id,
              email: discordUser.email,
              username: discordUser.username,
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

    // Generate JWT tokens
    const tokens = await this.generateTokens(user.id, user.email || discordUser.email || '');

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

