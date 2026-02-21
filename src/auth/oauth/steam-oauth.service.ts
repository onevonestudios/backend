import { Injectable, BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { PrismaService } from '../../database/prisma.service';
import { JwtService } from '@nestjs/jwt';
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
     * Generates the Steam OpenID authentication URL
     * @param returnUrl The URL to return to after authentication
     * @returns The full authentication URL to redirect the user to
     */
    getAuthorizationUrl(returnUrl: string): string {
        const { redirectUri } = this.configService.oauth.steam;
        if (!redirectUri) {
            throw new BadRequestException('Steam OAuth is not configured');
        }

        const params = new URLSearchParams({
            'openid.ns': 'http://specs.openid.net/auth/2.0',
            'openid.mode': 'checkid_setup',
            'openid.return_to': redirectUri,
            'openid.realm': redirectUri.split('/').slice(0, 3).join('/'), // Extract base URL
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
     * @param params The OpenID callback parameters
     * @returns JWT tokens and user information
     */
    async handleCallback(params: Record<string, any>): Promise<{ accessToken: string; refreshToken: string; user: any }> {
        // Validate OpenID response and get SteamID
        const steamId = await this.validateOpenIdResponse(params);

        // Get player information from Steam API
        const steamUser = await this.getPlayerSummary(steamId);

        // Find or create user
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
        if (oauthAccount) {
            // Update existing account
            oauthAccount = await this.prisma.oAuthAccount.update({
                where: { id: oauthAccount.id },
                data: {
                    username: steamUser.personaname,
                    displayName: steamUser.realname || steamUser.personaname,
                    avatarUrl: steamUser.avatarfull,
                    // Steam OpenID doesn't provide access tokens, so we store the steamId as a reference
                    accessToken: steamId,
                },
                include: { user: { include: { profile: true } } },
            });
            user = oauthAccount.user;
        } else {
            // Create new user and OAuth account
            // Note: Steam doesn't provide email via OpenID, so we create user without email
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
                            accessToken: steamId, // Store steamId for reference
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

