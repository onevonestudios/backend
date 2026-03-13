import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { SkillTier } from '@prisma/client';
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
  ) { }

  getAuthorizationUrl(state: string): string {
    const { clientId, redirectUri } = this.configService.oauth.discord;
    if (!clientId) {
      throw new BadRequestException('Discord OAuth is not configured');
    }

    const scopes = ['identify', 'email'];

    return `${this.authUrl}?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=${scopes.join('+')}&state=${state}`;
  }

  async handleCallback(code: string, linkUserId?: string): Promise<{ accessToken: string; refreshToken: string; user: any }> {
    const { clientId, clientSecret, redirectUri } = this.configService.oauth.discord;
    if (!clientId || !clientSecret) {
      throw new BadRequestException('Discord OAuth is not configured');
    }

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

    const { access_token, refresh_token, expires_in } = tokenResponse.data;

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

    // Check if this Discord account is already linked
    let oauthAccount = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerId: {
          provider: 'DISCORD',
          providerId: discordUser.id,
        },
      },
      include: { user: { include: { profile: true } } },
    });

    let user;

    // If linkUserId is provided, we're linking to an existing user
    if (linkUserId) {
      if (oauthAccount) {
        // Discord account already linked to another user
        if (oauthAccount.userId !== linkUserId) {
          throw new BadRequestException('This Discord account is already linked to another user');
        }
        // Already linked to this user, just update tokens
        oauthAccount = await this.prisma.oAuthAccount.update({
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
        // Link new Discord account to existing user
        oauthAccount = await this.prisma.oAuthAccount.create({
          data: {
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
            userId: linkUserId,
          },
          include: { user: { include: { profile: true } } },
        });
        user = oauthAccount.user;
      }
    } else {
      // Normal OAuth login flow (no linking)
      if (oauthAccount) {
        // Update existing account
        oauthAccount = await this.prisma.oAuthAccount.update({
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
        // Check if user with this email already exists
        const existingUser = discordUser.email 
          ? await this.prisma.user.findUnique({
              where: { email: discordUser.email },
              include: { 
                profile: true,
                oauthAccounts: {
                  where: { provider: 'DISCORD' }
                }
              },
            })
          : null;

        if (existingUser) {
          if (existingUser.oauthAccounts.length > 0) {
            throw new BadRequestException('User with this email already has a different Discord account linked.');
          }

          // Link new Discord account to existing user
          oauthAccount = await this.prisma.oAuthAccount.create({
            data: {
              provider: 'DISCORD',
              providerId: discordUser.id,
              userId: existingUser.id, // Link to existing user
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
          user = existingUser;
        } else {
          // Create new user and OAuth account
          user = await this.prisma.user.create({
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

