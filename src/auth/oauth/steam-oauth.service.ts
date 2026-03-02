import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';
import { JwtService } from '@nestjs/jwt';
import { SkillTier } from '@prisma/client';
import axios from 'axios';

interface SteamPlayerSummary {
    steamid: string;
    personaname: string;
    profileurl: string;
    avatar: string;
    avatarmedium: string;
    avatarfull: string;
    personastate: number;
    communityvisibilitystate: number;
    profilestate: number;
    lastlogoff: number;
    commentpermission?: number;
    realname?: string;
    primaryclanid?: string;
    timecreated?: number;
    gameid?: string;
    gameserverip?: string;
    gameextrainfo?: string;
    loccountrycode?: string;
}

@Injectable()
export class SteamOAuthService {
    private readonly openIdEndpoint = 'https://steamcommunity.com/openid/login';
    private readonly playerSummaryUrl = 'https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/';

    constructor(
        private configService: ConfigService,
        private prisma: PrismaService,
        private jwtService: JwtService,
    ) { }

    /**
     * Generates the Steam OpenID authentication URL.
     * @param state Optional state key for OAuth state store (if provided, return_to includes ?state= for callback lookup).
     * @returns The full authentication URL to redirect the user to
     */
    getAuthorizationUrl(state?: string): string {
        const { redirectUri } = this.configService.oauth.steam;
        if (!redirectUri) {
            throw new BadRequestException('Steam OAuth is not configured');
        }

        const returnTo = state ? `${redirectUri}${redirectUri.includes('?') ? '&' : '?'}state=${encodeURIComponent(state)}` : redirectUri;
        const params = new URLSearchParams({
            'openid.ns': 'http://specs.openid.net/auth/2.0',
            'openid.mode': 'checkid_setup',
            'openid.return_to': returnTo,
            'openid.realm': redirectUri.split('/').slice(0, 3).join('/'),
            'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
            'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
        });

        return `${this.openIdEndpoint}?${params.toString()}`;
    }

    /**
     * Validates the OpenID response from Steam and extracts the SteamID
     * @param params The query parameters from the callback
     * @returns The validated SteamID
     */
    async validateOpenIdResponse(params: Record<string, any>): Promise<string> {
        // Verify the response is valid
        if (params['openid.mode'] !== 'id_res') {
            throw new BadRequestException('Invalid OpenID response mode');
        }

        // Verify the response with Steam
        const verifyParams = { ...params };
        verifyParams['openid.mode'] = 'check_authentication';

        const response = await axios.post(
            this.openIdEndpoint,
            new URLSearchParams(verifyParams).toString(),
            {
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
            },
        );

        // Check if validation was successful
        if (!response.data.includes('is_valid:true')) {
            throw new BadRequestException('Steam OpenID validation failed');
        }

        // Extract SteamID from claimed_id
        const claimedId = params['openid.claimed_id'];
        const steamIdMatch = claimedId?.match(/\/id\/(\d+)$/);

        if (!steamIdMatch || !steamIdMatch[1]) {
            throw new BadRequestException('Failed to extract SteamID from response');
        }

        return steamIdMatch[1];
    }

    /**
     * Fetches player information from Steam Web API
     * @param steamId The Steam user ID
     * @returns Player summary data
     */
    async getPlayerSummary(steamId: string): Promise<SteamPlayerSummary> {
        const { apiKey } = this.configService.oauth.steam;

        if (!apiKey) {
            throw new BadRequestException('Steam API key is not configured');
        }

        const response = await axios.get(this.playerSummaryUrl, {
            params: {
                key: apiKey,
                steamids: steamId,
            },
        });

        const players = response.data?.response?.players;
        if (!players || players.length === 0) {
            throw new BadRequestException('Failed to fetch Steam player information');
        }

        return players[0];
    }

    /**
     * Handles the complete Steam authentication flow
     * @param params The OpenID callback parameters (including optional state from return_to)
     * @param linkUserId Optional user ID when linking to existing user
     * @returns JWT tokens and user information
     */
    async handleCallback(params: Record<string, any>, linkUserId?: string): Promise<{ accessToken: string; refreshToken: string; user: any }> {
        const steamId = await this.validateOpenIdResponse(params);
        const steamUser = await this.getPlayerSummary(steamId);

        let oauthAccount = await this.prisma.oAuthAccount.findUnique({
            where: {
                provider_providerId: {
                    provider: 'STEAM',
                    providerId: steamId,
                },
            },
            include: { user: { include: { profile: true } } },
        });

        let user;
        if (linkUserId) {
            if (oauthAccount) {
                if (oauthAccount.userId !== linkUserId) {
                    throw new BadRequestException('This Steam account is already linked to another user');
                }
                oauthAccount = await this.prisma.oAuthAccount.update({
                    where: { id: oauthAccount.id },
                    data: {
                        username: steamUser.personaname,
                        displayName: steamUser.realname || steamUser.personaname,
                        avatarUrl: steamUser.avatarfull,
                        accessToken: steamId,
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
                        provider: 'STEAM',
                        providerId: steamId,
                        userId: linkUserId,
                        username: steamUser.personaname,
                        displayName: steamUser.realname || steamUser.personaname,
                        avatarUrl: steamUser.avatarfull,
                        accessToken: steamId,
                    },
                });
                user = linkUser;
            }
        } else if (oauthAccount) {
            oauthAccount = await this.prisma.oAuthAccount.update({
                where: { id: oauthAccount.id },
                data: {
                    username: steamUser.personaname,
                    displayName: steamUser.realname || steamUser.personaname,
                    avatarUrl: steamUser.avatarfull,
                    accessToken: steamId,
                },
                include: { user: { include: { profile: true } } },
            });
            user = oauthAccount.user;
        } else {
            user = await this.prisma.user.create({
                data: {
                    emailVerified: false,
                    oauthAccounts: {
                        create: {
                            provider: 'STEAM',
                            providerId: steamId,
                            username: steamUser.personaname,
                            displayName: steamUser.realname || steamUser.personaname,
                            avatarUrl: steamUser.avatarfull,
                            accessToken: steamId,
                        },
                    },
                    profile: {
                        create: {
                            displayName: steamUser.realname || steamUser.personaname,
                            avatarUrl: steamUser.avatarfull,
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
        const tokens = await this.generateTokens(user.id, user.email || `steam_${steamId}@placeholder.local`);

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

