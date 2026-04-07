import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';
import { ProfileDisplayNameService } from '../../database/profile-display-name.service';
import { JwtService } from '@nestjs/jwt';
import axios from 'axios';

interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
  token_type: string;
}

interface GoogleUserInfo {
  id: string;
  email?: string;
  verified_email?: boolean;
  name?: string;
  picture?: string;
}

interface YoutubeChannelItem {
  id: string;
  snippet?: {
    title?: string;
    customUrl?: string;
  };
}

function extractGoogleErrorBody(record: Record<string, unknown>): string | null {
  const nested = record.error;
  if (typeof nested === 'string' && nested.length > 0) return nested;
  if (nested && typeof nested === 'object') {
    const msg = (nested as { message?: string }).message;
    if (typeof msg === 'string' && msg.length > 0) return msg;
  }
  const desc = record.error_description;
  if (typeof desc === 'string' && desc.length > 0) return desc;
  return null;
}

/** Parses Google / YouTube JSON (or JSON-as-string) error bodies. */
function googleHttpErrorMessage(error: unknown): string | null {
  if (!axios.isAxiosError(error)) return null;
  const data = error.response?.data;
  if (typeof data === 'string') {
    const t = data.trim();
    if (t.startsWith('{')) {
      try {
        return extractGoogleErrorBody(JSON.parse(t) as Record<string, unknown>);
      } catch {
        return t.slice(0, 400) || null;
      }
    }
    return t.length > 0 ? t.slice(0, 400) : null;
  }
  if (!data || typeof data !== 'object') return null;
  return extractGoogleErrorBody(data as Record<string, unknown>);
}

function axiosToBadRequestMessage(err: unknown): string {
  if (!axios.isAxiosError(err)) {
    return err instanceof Error ? err.message : 'YouTube authentication failed';
  }
  const fromApi = googleHttpErrorMessage(err);
  if (fromApi) return fromApi;
  const status = err.response?.status;
  const raw =
    typeof err.response?.data === 'string'
      ? err.response.data.slice(0, 400)
      : err.response?.data != null
        ? JSON.stringify(err.response.data).slice(0, 500)
        : '';
  const hint403 =
    status === 403
      ? ' Typical fix: Google Cloud Console → same project as your OAuth client → enable "YouTube Data API v3" → wait 1–2 min. If the OAuth consent screen is in Testing, add this Google account under Test users.'
      : '';
  if (raw) {
    return `Google API HTTP ${status ?? '?'}: ${raw}.${hint403}`;
  }
  return `${err.message || 'Request to Google failed'}.${hint403}`;
}

@Injectable()
export class YoutubeOAuthService {
  private readonly authUrl = 'https://accounts.google.com/o/oauth2/v2/auth';
  private readonly tokenUrl = 'https://oauth2.googleapis.com/token';
  private readonly revokeUrl = 'https://oauth2.googleapis.com/revoke';
  private readonly userInfoUrl = 'https://www.googleapis.com/oauth2/v2/userinfo';
  private readonly channelsUrl = 'https://www.googleapis.com/youtube/v3/channels';

  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
    private jwtService: JwtService,
    private profileDisplayName: ProfileDisplayNameService,
  ) {}

  getAuthorizationUrl(state: string): string {
    const { clientId, redirectUri } = this.configService.oauth.google;
    if (!clientId || !redirectUri) {
      throw new BadRequestException('YouTube (Google) OAuth is not configured');
    }

    const scope = [
      'openid',
      'email',
      'profile',
      'https://www.googleapis.com/auth/youtube.readonly',
    ].join(' ');

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope,
      access_type: 'offline',
      prompt: 'consent',
      state,
    });

    return `${this.authUrl}?${params.toString()}`;
  }

  async handleCallback(
    code: string,
    linkUserId?: string,
  ): Promise<{ accessToken: string; refreshToken: string; user: any }> {
    const { clientId, clientSecret, redirectUri } = this.configService.oauth.google;
    if (!clientId || !clientSecret || !redirectUri) {
      throw new BadRequestException('YouTube (Google) OAuth is not configured');
    }

    let access_token: string;
    let refresh_token: string | undefined;
    let expires_in: number;
    let googleUser: GoogleUserInfo;
    let channelsRes: { data: { items?: YoutubeChannelItem[] } };

    try {
      const tokenResponse = await axios.post<GoogleTokenResponse>(
        this.tokenUrl,
        new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }).toString(),
        {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        },
      );
      ({ access_token, refresh_token, expires_in } = tokenResponse.data);

      const userInfoRes = await axios.get<GoogleUserInfo>(this.userInfoUrl, {
        headers: { Authorization: `Bearer ${access_token}` },
      });
      googleUser = userInfoRes.data;

      channelsRes = await axios.get<{ items?: YoutubeChannelItem[] }>(
        this.channelsUrl,
        {
          params: { part: 'snippet', mine: 'true' },
          headers: { Authorization: `Bearer ${access_token}` },
        },
      );
    } catch (err) {
      if (axios.isAxiosError(err)) {
        throw new BadRequestException(axiosToBadRequestMessage(err));
      }
      throw err;
    }

    const channel = channelsRes.data?.items?.[0];
    if (!channel?.id) {
      throw new BadRequestException(
        'No YouTube channel found for this Google account. Create a channel at youtube.com first, then try again.',
      );
    }

    const channelTitle = channel.snippet?.title ?? 'YouTube';
    const customUrl = channel.snippet?.customUrl?.replace(/^@/, '') ?? null;
    const usernameForRow = customUrl || channel.id;

    let oauthAccount = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerId: {
          provider: 'YOUTUBE',
          providerId: channel.id,
        },
      },
      include: { user: { include: { profile: true } } },
    });

    let user;
    if (linkUserId) {
      if (oauthAccount) {
        if (oauthAccount.userId !== linkUserId) {
          throw new BadRequestException(
            'This YouTube channel is already linked to another account',
          );
        }
        oauthAccount = await this.prisma.oAuthAccount.update({
          where: { id: oauthAccount.id },
          data: {
            email: googleUser.email ?? oauthAccount.email,
            username: usernameForRow,
            displayName: channelTitle,
            avatarUrl: googleUser.picture ?? oauthAccount.avatarUrl,
            accessToken: access_token,
            refreshToken: refresh_token ?? oauthAccount.refreshToken,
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
        const existingYoutubeForUser = await this.prisma.oAuthAccount.findUnique({
          where: {
            userId_provider: { userId: linkUserId, provider: 'YOUTUBE' },
          },
        });
        if (existingYoutubeForUser) {
          await this.prisma.oAuthAccount.delete({
            where: { id: existingYoutubeForUser.id },
          });
        }
        await this.prisma.oAuthAccount.create({
          data: {
            provider: 'YOUTUBE',
            providerId: channel.id,
            userId: linkUserId,
            email: googleUser.email,
            username: usernameForRow,
            displayName: channelTitle,
            avatarUrl: googleUser.picture,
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
          email: googleUser.email ?? oauthAccount.email,
          username: usernameForRow,
          displayName: channelTitle,
          avatarUrl: googleUser.picture ?? oauthAccount.avatarUrl,
          accessToken: access_token,
          refreshToken: refresh_token ?? oauthAccount.refreshToken,
          tokenExpiresAt: expires_in
            ? new Date(Date.now() + expires_in * 1000)
            : null,
        },
        include: { user: { include: { profile: true } } },
      });
      user = oauthAccount.user;
    } else {
      const existingUser =
        googleUser.email &&
        (await this.prisma.user.findUnique({
          where: { email: googleUser.email },
          include: { profile: true },
        }));

      if (existingUser) {
        await this.prisma.oAuthAccount.create({
          data: {
            provider: 'YOUTUBE',
            providerId: channel.id,
            userId: existingUser.id,
            email: googleUser.email,
            username: usernameForRow,
            displayName: channelTitle,
            avatarUrl: googleUser.picture,
            accessToken: access_token,
            refreshToken: refresh_token,
            tokenExpiresAt: expires_in
              ? new Date(Date.now() + expires_in * 1000)
              : null,
          },
        });
        user = existingUser;
      } else {
        const uniqueProfileName = await this.profileDisplayName.allocateUnique(channelTitle);
        user = await this.prisma.user.create({
          data: {
            email: googleUser.email,
            emailVerified: !!googleUser.verified_email,
            oauthAccounts: {
              create: {
                provider: 'YOUTUBE',
                providerId: channel.id,
                email: googleUser.email,
                username: usernameForRow,
                displayName: channelTitle,
                avatarUrl: googleUser.picture,
                accessToken: access_token,
                refreshToken: refresh_token,
                tokenExpiresAt: expires_in
                  ? new Date(Date.now() + expires_in * 1000)
                  : null,
              },
            },
            profile: {
              create: {
                displayName: uniqueProfileName,
                avatarUrl: googleUser.picture,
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

    const tokens = await this.generateTokens(
      user.id,
      user.email || googleUser.email || '',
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

  async revokeToken(accessToken: string | null, refreshToken?: string | null): Promise<void> {
    const revoke = async (token: string) => {
      try {
        await axios.post(
          this.revokeUrl,
          new URLSearchParams({ token }).toString(),
          {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            validateStatus: () => true,
          },
        );
      } catch {
        /* ignore */
      }
    };

    if (accessToken) await revoke(accessToken);
    else if (refreshToken) await revoke(refreshToken);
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
