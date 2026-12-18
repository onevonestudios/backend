import {
  Controller,
  Post,
  Get,
  Body,
  Query,
  HttpCode,
  HttpStatus,
  HttpException,
  UnauthorizedException,
  UseGuards,
  Res,
  Req,
  Redirect,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiTags,
  ApiOperation,
  ApiResponse as SwaggerApiResponse,
  ApiBearerAuth,
  ApiQuery,
  ApiBody,
  ApiConsumes,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { User } from '@prisma/client';
import { AuthService } from './auth.service';
import { RefreshSessionService } from './refresh-session.service';
import { ConfigService } from '../config/config.service';
import { TwitchOAuthService } from './oauth/twitch-oauth.service';
import { DiscordOAuthService } from './oauth/discord-oauth.service';
import { EAOAuthService } from './oauth/ea-oauth.service';
import { PSNOAuthService } from './oauth/psn-oauth.service';
import { SteamOAuthService } from './oauth/steam-oauth.service';
import { YoutubeOAuthService } from './oauth/youtube-oauth.service';
import { OAuthStateStore } from './oauth-state.store';
import { OAuthTokenExchangeStore } from './oauth-token-exchange.store';
import {
  OAuthExchangeDto,
  oauthExchangeSchema,
} from './dto/oauth-exchange.dto';
import {
  OAuthLinkSessionDto,
  oauthLinkSessionSchema,
} from './dto/oauth-link-session.dto';
import { RegisterDto } from './dto/register.dto';
import {
  RegisterFcMobileDto,
  registerFcMobileSchema,
} from './dto/register-fc-mobile.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { ResendVerificationDto } from './dto/resend-verification.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { CompleteSetupDto } from './dto/complete-setup.dto';
import { SetPasswordDto } from './dto/set-password.dto';
import { Public } from '../common/decorators/public.decorator';

function oauthRedirectErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof HttpException) {
    const res = error.getResponse();
    if (typeof res === 'string') return res;
    if (typeof res === 'object' && res !== null && 'message' in res) {
      const m = (res as { message: unknown }).message;
      if (Array.isArray(m)) {
        return m.filter((x): x is string => typeof x === 'string').join('; ');
      }
      if (typeof m === 'string') return m;
    }
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { randomBytes } from 'crypto';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { ApiResponse } from '../common/interfaces/api-response.interface';
import { response } from '../common/utils/response.util';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import {
  REFRESH_TOKEN_COOKIE_NAME,
  setRefreshTokenCookie,
  clearRefreshTokenCookie,
} from './auth-cookies.util';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly oauthStateStore: OAuthStateStore,
    private readonly twitchOAuthService: TwitchOAuthService,
    private readonly discordOAuthService: DiscordOAuthService,
    private readonly eaOAuthService: EAOAuthService,
    private readonly psnOAuthService: PSNOAuthService,
    private readonly steamOAuthService: SteamOAuthService,
    private readonly youtubeOAuthService: YoutubeOAuthService,
    private readonly configService: ConfigService,
    private readonly oauthTokenExchangeStore: OAuthTokenExchangeStore,
    private readonly refreshSessionService: RefreshSessionService,
  ) { }

  /**
   * Build redirect URL with one-time exchange code (no JWT in query).
   */
  private buildOAuthLoginRedirectUrl(
    callbackBaseUrl: string,
    accessToken: string,
    refreshToken: string,
    extras?: { twitchLogin?: string },
  ): string {
    const code = this.oauthTokenExchangeStore.create({
      accessToken,
      refreshToken,
      twitchLogin: extras?.twitchLogin,
    });
    const url = new URL(callbackBaseUrl);
    url.searchParams.set('code', code);
    return url.toString();
  }

  private getProviderAuthorizationUrl(
    provider:
      | 'twitch'
      | 'youtube'
      | 'discord'
      | 'ea'
      | 'psn'
      | 'steam',
    state: string,
  ): string {
    switch (provider) {
      case 'twitch':
        return this.twitchOAuthService.getAuthorizationUrl(state);
      case 'youtube':
        return this.youtubeOAuthService.getAuthorizationUrl(state);
      case 'discord':
        return this.discordOAuthService.getAuthorizationUrl(state);
      case 'ea':
        return this.eaOAuthService.getAuthorizationUrl(state);
      case 'psn':
        return this.psnOAuthService.getAuthorizationUrl(state);
      case 'steam':
        return this.steamOAuthService.getAuthorizationUrl(state);
    }
  }

  /**
   * Creates a new user account.
   *
   * @function register
   * @param {RegisterDto} request - The request object containing email, password, and displayName.
   * @returns {Promise<ApiResponse<{user: Object}>>} A promise resolving to an object indicating the status of the registration and the created user data.
   */
  @Public()
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Register a new user' })
  @ApiBody({ type: RegisterDto })
  @SwaggerApiResponse({ status: 201, description: 'User registered successfully' })
  @SwaggerApiResponse({ status: 409, description: 'User already exists' })
  async register(@Body() request: RegisterDto): Promise<ApiResponse<{ user: any }>> {
    const result = await this.authService.register(request);
    return response(result, 'Registration successful. Please check your email to verify your account.');
  }

  @Public()
  @Post('register-fc-mobile')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Register an FC Mobile account with email and password',
  })
  @ApiBody({ type: RegisterFcMobileDto })
  @SwaggerApiResponse({ status: 201, description: 'User registered successfully' })
  @SwaggerApiResponse({ status: 409, description: 'User already exists' })
  async registerFcMobile(
    @Body(new ZodValidationPipe(registerFcMobileSchema)) request: RegisterFcMobileDto,
  ): Promise<ApiResponse<{ user: any }>> {
    const result = await this.authService.registerFcMobile(request);
    return response(
      result,
      'Registration successful. Please check your email to verify your account.',
    );
  }

  /**
   * Authenticates a user and returns JWT tokens.
   *
   * @function login
   * @param {LoginDto} request - The request object containing email and password.
   * @returns {Promise<ApiResponse<{accessToken: string, user: Object}>>} Access token in body; refresh token only in HttpOnly cookie.
   */
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login user' })
  @ApiBody({ type: LoginDto })
  @SwaggerApiResponse({ status: 200, description: 'Login successful' })
  @SwaggerApiResponse({ status: 401, description: 'Invalid credentials' })
  async login(
    @Body() request: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<{ accessToken: string; user: any }>> {
    const result = await this.authService.login(request);
    setRefreshTokenCookie(res, result.refreshToken, this.configService);
    return response(
      { accessToken: result.accessToken, user: result.user },
      'Login successful',
    );
  }

  /**
   * Refreshes the access token using a refresh token.
   *
   * @function refresh
   * @param {RefreshTokenDto} request - The request object containing the refresh token.
   * @returns {Promise<ApiResponse<{accessToken: string}>>} New access token; rotated refresh token only in HttpOnly cookie.
   */
  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh access token (refresh JWT from HttpOnly cookie or body)' })
  @ApiBody({ type: RefreshTokenDto, required: false })
  @SwaggerApiResponse({ status: 200, description: 'Token refreshed successfully' })
  @SwaggerApiResponse({ status: 401, description: 'Invalid refresh token' })
  async refresh(
    @Body() request: RefreshTokenDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<{ accessToken: string }>> {
    const fromCookie = req.cookies?.[REFRESH_TOKEN_COOKIE_NAME];
    const refreshToken = fromCookie ?? request.refreshToken;
    if (!refreshToken) {
      throw new UnauthorizedException('Invalid refresh token');
    }
    const result = await this.authService.refreshToken(refreshToken);
    setRefreshTokenCookie(res, result.refreshToken, this.configService);
    return response({ accessToken: result.accessToken }, 'Token refreshed successfully');
  }

  /**
   * Clears HttpOnly refresh cookie and revokes the session using only that cookie (no access token).
   * Used when the client clears state without a Bearer token but the refresh cookie remains.
   */
  @Public()
  @Post('logout-session')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'End session using refresh cookie only (clear cookie + revoke chain)' })
  @SwaggerApiResponse({ status: 200, description: 'Session cleared' })
  async logoutSession(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<ApiResponse<null>> {
    const raw = req.cookies?.[REFRESH_TOKEN_COOKIE_NAME];
    clearRefreshTokenCookie(res, this.configService);
    if (raw) {
      await this.refreshSessionService.revokeByRefreshTokenString(raw);
    }
    return response(null, 'Session cleared');
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Log out current session (revoke refresh chain)' })
  @SwaggerApiResponse({ status: 200, description: 'Logged out' })
  @SwaggerApiResponse({ status: 401, description: 'Unauthorized' })
  async logout(
    @CurrentUser() user: User & { refreshFamilyId?: string | null },
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<null>> {
    if (user.refreshFamilyId) {
      await this.refreshSessionService.revokeFamily(user.id, user.refreshFamilyId);
    }
    await this.authService.clearFcMobilePresence(user.id);
    clearRefreshTokenCookie(res, this.configService);
    return response(null, 'Logged out successfully');
  }

  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Log out all sessions for this user' })
  @SwaggerApiResponse({ status: 200, description: 'All sessions revoked' })
  @SwaggerApiResponse({ status: 401, description: 'Unauthorized' })
  async logoutAll(
    @CurrentUser() user: User,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<null>> {
    await this.refreshSessionService.revokeAllForUser(user.id);
    await this.authService.clearFcMobilePresence(user.id);
    clearRefreshTokenCookie(res, this.configService);
    return response(null, 'All sessions logged out successfully');
  }

  @Public()
  @Post('oauth/exchange')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({ summary: 'Exchange one-time OAuth callback code for tokens' })
  @ApiBody({ type: OAuthExchangeDto })
  @SwaggerApiResponse({ status: 200, description: 'Tokens returned' })
  @SwaggerApiResponse({ status: 401, description: 'Invalid or expired code' })
  async oauthExchange(
    @Body(new ZodValidationPipe(oauthExchangeSchema)) dto: OAuthExchangeDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<
    ApiResponse<{
      accessToken: string;
      twitchLogin?: string;
    }>
  > {
    const payload = this.oauthTokenExchangeStore.consume(dto.code);
    if (!payload) {
      throw new UnauthorizedException('Invalid or expired OAuth code');
    }
    setRefreshTokenCookie(res, payload.refreshToken, this.configService);
    return response(
      {
        accessToken: payload.accessToken,
        twitchLogin: payload.twitchLogin,
      },
      'Tokens issued',
    );
  }

  @Post('oauth/link-session')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Start account linking OAuth (returns provider authorization URL)',
  })
  @ApiBody({ type: OAuthLinkSessionDto })
  @SwaggerApiResponse({ status: 200, description: 'Authorization URL' })
  async oauthLinkSession(
    @CurrentUser() user: { id: string },
    @Body(new ZodValidationPipe(oauthLinkSessionSchema)) dto: OAuthLinkSessionDto,
  ): Promise<ApiResponse<{ authorizationUrl: string }>> {
    const state = this.oauthStateStore.create({
      linkUserId: user.id,
      redirect: dto.redirect,
    });
    const authorizationUrl = this.getProviderAuthorizationUrl(
      dto.provider,
      state,
    );
    return response({ authorizationUrl }, 'Open authorization URL in the browser');
  }

  /**
   * Verifies a user's email address using OTP code.
   *
   * @function verifyEmail
   * @param {VerifyEmailDto} request - The request object containing email and OTP code.
   * @returns {Promise<ApiResponse<null>>} A promise resolving to an object indicating the status of the verification.
   */
  @Public()
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify email address' })
  @ApiBody({ type: VerifyEmailDto })
  @SwaggerApiResponse({ status: 200, description: 'Email verified successfully' })
  @SwaggerApiResponse({ status: 400, description: 'Invalid or expired OTP' })
  async verifyEmail(@Body() request: VerifyEmailDto): Promise<ApiResponse<null>> {
    await this.authService.verifyEmail(request);
    return response(null, 'Email verified successfully');
  }

  /**
   * Resends email verification OTP code.
   *
   * @function resendVerification
   * @param {ResendVerificationDto} request - The request object containing the user's email address.
   * @returns {Promise<ApiResponse<null>>} A promise resolving to an object indicating the status of the OTP resend request.
   */
  @Public()
  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resend verification OTP' })
  @ApiBody({ type: ResendVerificationDto })
  @SwaggerApiResponse({ status: 200, description: 'Verification OTP sent' })
  @SwaggerApiResponse({ status: 400, description: 'Email already verified' })
  async resendVerification(@Body() request: ResendVerificationDto): Promise<ApiResponse<null>> {
    await this.authService.resendVerificationOtp(request.email);
    return response(null, 'If an account with that email exists and is not verified, a new OTP code has been sent.');
  }

  /**
   * Requests a password reset email.
   *
   * @function forgotPassword
   * @param {ForgotPasswordDto} request - The request object containing the user's email address.
   * @returns {Promise<ApiResponse<null>>} A promise resolving to an object indicating the status of the password reset request.
   */
  @Public()
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request password reset' })
  @ApiBody({ type: ForgotPasswordDto })
  @SwaggerApiResponse({ status: 200, description: 'Password reset email sent' })
  async forgotPassword(@Body() request: ForgotPasswordDto): Promise<ApiResponse<null>> {
    await this.authService.forgotPassword(request);
    return response(null, 'If an account with that email exists, a password reset link has been sent.');
  }

  /**
   * Resets a user's password.
   *
   * @function resetPassword
   * @param {ResetPasswordDto} request - The request object containing the reset token and new password.
   * @returns {Promise<ApiResponse<null>>} A promise resolving to an object indicating the status of the password reset.
   */
  @Public()
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reset password' })
  @ApiBody({ type: ResetPasswordDto })
  @SwaggerApiResponse({ status: 200, description: 'Password reset successfully' })
  @SwaggerApiResponse({ status: 400, description: 'Invalid or expired token' })
  async resetPassword(@Body() request: ResetPasswordDto): Promise<ApiResponse<null>> {
    await this.authService.resetPassword(request);
    return response(null, 'Password reset successfully');
  }

  @Public()
  @Post('complete-setup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Complete account setup' })
  @ApiBody({ type: CompleteSetupDto })
  @SwaggerApiResponse({ status: 200, description: 'Setup completed successfully' })
  async completeSetup(
    @Body() request: CompleteSetupDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<{ accessToken: string; user: any }>> {
    const result = await this.authService.completeSetup(request);
    setRefreshTokenCookie(res, result.refreshToken, this.configService);
    return response(
      { accessToken: result.accessToken, user: result.user },
      'Account setup completed successfully',
    );
  }

  @Post('set-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set password for OAuth-only account' })
  @ApiBearerAuth('JWT-auth')
  @ApiBody({ type: SetPasswordDto })
  @SwaggerApiResponse({ status: 200, description: 'Password set successfully' })
  @SwaggerApiResponse({ status: 400, description: 'Account already has a password' })
  async setPassword(
    @CurrentUser() user: { id: string },
    @Body() dto: SetPasswordDto,
  ): Promise<ApiResponse<null>> {
    await this.authService.setPassword(user.id, dto);
    return response(null, 'Password set successfully');
  }

  /**
   * Initiates Twitch OAuth login flow.
   *
   * @function getTwitchAuth
   * @param {string} [redirect] - Optional frontend URL to redirect to after authentication.
   * @param {Response} res - The response object to perform the redirect.
   * @returns {void} Redirects to Twitch authorization page.
   */
  @Public()
  @Get('twitch')
  @ApiOperation({ summary: 'Initiate Twitch OAuth login' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to Twitch authorization' })
  @ApiQuery({
    name: 'redirect',
    required: false,
    description: 'Ignored; use POST /auth/oauth/link-session to link accounts',
  })
  getTwitchAuth(@Res() res?: Response) {
    const state = randomBytes(32).toString('hex');
    const authUrl = this.twitchOAuthService.getAuthorizationUrl(state);
    return res?.redirect(authUrl);
  }

  /**
   * Handles Twitch OAuth callback.
   *
   * @function twitchCallback
   * @param {string} code - The authorization code from Twitch.
   * @param {string} [redirect] - Optional frontend URL to redirect to after authentication.
   * @param {Response} res - The response object to perform the redirect.
   * @returns {Promise<void>} Redirects to frontend with tokens or error.
   */
  @Public()
  @Get('twitch/callback')
  @ApiOperation({ summary: 'Twitch OAuth callback' })
  @ApiQuery({ name: 'code', description: 'Authorization code from Twitch' })
  @ApiQuery({ name: 'state', description: 'State from Twitch' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to frontend' })
  async twitchCallback(
    @Query('code') code: string,
    @Query('state') state?: string,
    @Query('error') providerError?: string,
    @Res() res?: Response,
  ) {
    const defaultProfileUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/profile`;
    const defaultCallbackUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/callback`;
    const defaultErrorUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;

    let linkUserId: string | undefined;
    let redirect = defaultProfileUrl;
    if (state) {
      const payload = this.oauthStateStore.verify(state);
      if (payload?.linkUserId) {
        linkUserId = payload.linkUserId;
      }
      if (payload?.redirect) {
        redirect = payload.redirect;
      }
      // A JWT-shaped state that fails verification is an expired/tampered account-link
      // attempt. Never fall back to login/new-user creation in that case — only opaque
      // (non-signed) state belongs to a genuine social sign-in.
      if (!payload && this.oauthStateStore.isSignedStateShape(state)) {
        return res?.redirect(
          `${defaultProfileUrl}?error=${encodeURIComponent(
            'Your linking session expired. Please try connecting the account again.',
          )}`,
        );
      }
    }

    if (providerError) {
      const friendlyMessage = providerError === 'access_denied' ? 'Authorization was cancelled.' : `Sign in was not completed: ${providerError}.`;
      const target = linkUserId ? redirect : defaultErrorUrl;
      return res?.redirect(`${target}?error=${encodeURIComponent(friendlyMessage)}`);
    }

    try {
      const result = await this.twitchOAuthService.handleCallback(code, linkUserId);
      if (linkUserId) {
        return res?.redirect(
          `${redirect}?linked=success&provider=twitch&twitchLogin=${encodeURIComponent(result.twitchLogin)}`,
        );
      }
      const frontendUrl = redirect !== defaultProfileUrl ? redirect : defaultCallbackUrl;
      return res?.redirect(
        this.buildOAuthLoginRedirectUrl(frontendUrl, result.accessToken, result.refreshToken, {
          twitchLogin: result.twitchLogin,
        }),
      );
    } catch (error) {
      let message = error?.message || 'Twitch authentication failed';
      if (typeof message === 'string' && (message.includes('status code 400') || message.includes('400'))) {
        message = 'Authorization was cancelled.';
      }
      const isAlreadyLinkedError = typeof message === 'string' && message.toLowerCase().includes('already linked');
      if (linkUserId || isAlreadyLinkedError) {
        return res?.redirect(`${redirect}?error=${encodeURIComponent(message)}`);
      }
      const frontendUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;
      return res?.redirect(`${frontendUrl}?error=${encodeURIComponent(message)}`);
    }
  }

  @Public()
  @Get('youtube')
  @ApiOperation({ summary: 'Initiate YouTube (Google) OAuth for channel linking or login' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to Google authorization' })
  @ApiQuery({
    name: 'redirect',
    required: false,
    description: 'Ignored; use POST /auth/oauth/link-session to link accounts',
  })
  getYoutubeAuth(@Res() res?: Response) {
    const state = randomBytes(32).toString('hex');
    const authUrl = this.youtubeOAuthService.getAuthorizationUrl(state);
    return res?.redirect(authUrl);
  }

  @Public()
  @Get('youtube/callback')
  @ApiOperation({ summary: 'YouTube (Google) OAuth callback' })
  @ApiQuery({ name: 'code', description: 'Authorization code from Google' })
  @ApiQuery({ name: 'state', description: 'State parameter' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to frontend' })
  async youtubeCallback(
    @Query('code') code: string,
    @Query('state') state?: string,
    @Query('error') providerError?: string,
    @Res() res?: Response,
  ) {
    const defaultProfileUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/profile`;
    const defaultCallbackUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/callback`;
    const defaultErrorUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;

    let linkUserId: string | undefined;
    let redirect = defaultProfileUrl;
    if (state) {
      const payload = this.oauthStateStore.verify(state);
      if (payload?.linkUserId) {
        linkUserId = payload.linkUserId;
      }
      if (payload?.redirect) {
        redirect = payload.redirect;
      }
      // A JWT-shaped state that fails verification is an expired/tampered account-link
      // attempt. Never fall back to login/new-user creation in that case — only opaque
      // (non-signed) state belongs to a genuine social sign-in.
      if (!payload && this.oauthStateStore.isSignedStateShape(state)) {
        return res?.redirect(
          `${defaultProfileUrl}?error=${encodeURIComponent(
            'Your linking session expired. Please try connecting the account again.',
          )}`,
        );
      }
    }

    if (providerError) {
      const friendlyMessage =
        providerError === 'access_denied'
          ? 'Authorization was cancelled.'
          : `Sign in was not completed: ${providerError}.`;
      const target = linkUserId ? redirect : defaultErrorUrl;
      return res?.redirect(`${target}?error=${encodeURIComponent(friendlyMessage)}`);
    }

    try {
      const result = await this.youtubeOAuthService.handleCallback(code, linkUserId);
      if (linkUserId) {
        return res?.redirect(`${redirect}?linked=success&provider=youtube`);
      }
      const frontendUrl = redirect !== defaultProfileUrl ? redirect : defaultCallbackUrl;
      return res?.redirect(
        this.buildOAuthLoginRedirectUrl(
          frontendUrl,
          result.accessToken,
          result.refreshToken,
        ),
      );
    } catch (error) {
      let message = oauthRedirectErrorMessage(error, 'YouTube authentication failed');
      if (
        typeof message === 'string' &&
        (message.includes('status code 400') || message.includes('400'))
      ) {
        message = 'Authorization was cancelled.';
      }
      const isAlreadyLinkedError =
        typeof message === 'string' && message.toLowerCase().includes('already linked');
      if (linkUserId || isAlreadyLinkedError) {
        return res?.redirect(`${redirect}?error=${encodeURIComponent(message)}`);
      }
      const frontendUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;
      return res?.redirect(`${frontendUrl}?error=${encodeURIComponent(message)}`);
    }
  }

  /**
   * Initiates Discord OAuth login flow.
   *
   * @function getDiscordAuth
   * @param {string} [redirect] - Optional frontend URL to redirect to after authentication.
   * @param {Response} res - The response object to perform the redirect.
   * @returns {void} Redirects to Discord authorization page.
   */
  @Public()
  @Get('discord')
  @ApiOperation({ summary: 'Initiate Discord OAuth login' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to Discord authorization' })
  @ApiQuery({
    name: 'redirect',
    required: false,
    description: 'Optional post-login frontend URL (stored in OAuth state)',
  })
  getDiscordAuth(@Query('redirect') redirect?: string, @Res() res?: Response) {
    const state = redirect
      ? this.oauthStateStore.create({ redirect })
      : randomBytes(32).toString('hex');
    const authUrl = this.discordOAuthService.getAuthorizationUrl(state);
    return res?.redirect(authUrl);
  }

  /**
   * Handles Discord OAuth callback.
   *
   * @function discordCallback
   * @param {string} code - The authorization code from Discord.
   * @param {string} [redirect] - Optional frontend URL to redirect to after authentication.
   * @param {Response} res - The response object to perform the redirect.
   * @returns {Promise<void>} Redirects to frontend with tokens or error.
   */
  @Public()
  @Get('discord/callback')
  @ApiOperation({ summary: 'Discord OAuth callback' })
  @ApiQuery({ name: 'code', description: 'Authorization code from Discord' })
  @ApiQuery({ name: 'state', required: false, description: 'OAuth state' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to frontend' })
  async discordCallback(
    @Query('code') code: string,
    @Query('state') state?: string,
    @Query('error') providerError?: string,
    @Res() res?: Response,
  ) {
    const defaultProfileUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/profile`;
    const defaultCallbackUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/callback`;
    const defaultErrorUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;

    let linkUserId: string | undefined;
    let redirect: string | undefined;
    if (state) {
      const payload = this.oauthStateStore.verify(state);
      if (payload?.linkUserId) {
        linkUserId = payload.linkUserId;
      }
      if (payload?.redirect) {
        redirect = payload.redirect;
      }
      // A JWT-shaped state that fails verification is an expired/tampered account-link
      // attempt. Never fall back to login/new-user creation in that case — only opaque
      // (non-signed) state belongs to a genuine social sign-in.
      if (!payload && this.oauthStateStore.isSignedStateShape(state)) {
        return res?.redirect(
          `${defaultProfileUrl}?error=${encodeURIComponent(
            'Your linking session expired. Please try connecting the account again.',
          )}`,
        );
      }
    }

    if (providerError) {
      const friendlyMessage =
        providerError === 'access_denied'
          ? 'Authorization was cancelled.'
          : `Sign in was not completed: ${providerError}.`;
      const target = linkUserId ? (redirect || defaultProfileUrl) : defaultErrorUrl;
      return res?.redirect(`${target}?error=${encodeURIComponent(friendlyMessage)}`);
    }

    try {
      const result = await this.discordOAuthService.handleCallback(code, linkUserId);
      if (linkUserId) {
        const frontendUrl = redirect || defaultProfileUrl;
        return res?.redirect(`${frontendUrl}?linked=success&provider=discord`);
      }
      const frontendUrl = redirect || defaultCallbackUrl;
      return res?.redirect(
        this.buildOAuthLoginRedirectUrl(
          frontendUrl,
          result.accessToken,
          result.refreshToken,
        ),
      );
    } catch (error) {
      let message = error?.message || 'Discord authentication failed';
      if (typeof message === 'string' && (message.includes('status code 400') || message.includes('400'))) {
        message = 'Authorization was cancelled.';
      }
      const frontendUrl = redirect || defaultErrorUrl;
      return res?.redirect(`${frontendUrl}?error=${encodeURIComponent(message)}`);
    }
  }

  /**
   * Initiates EA OAuth login flow.
   *
   * @function getEAAuth
   * @param {string} [redirect] - Optional frontend URL to redirect to after authentication.
   * @param {Response} res - The response object to perform the redirect.
   * @returns {void} Redirects to EA authorization page.
   */
  @Public()
  @Get('ea')
  @ApiOperation({ summary: 'Initiate EA OAuth login' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to EA authorization' })
  @ApiQuery({
    name: 'redirect',
    required: false,
    description: 'Ignored; use POST /auth/oauth/link-session to link accounts',
  })
  getEAAuth(@Res() res?: Response) {
    const state = randomBytes(32).toString('hex');
    const authUrl = this.eaOAuthService.getAuthorizationUrl(state);
    return res?.redirect(authUrl);
  }

  /**
   * Handles EA OAuth callback.
   *
   * @function eaCallback
   * @param {string} code - The authorization code from EA.
   * @param {string} [redirect] - Optional frontend URL to redirect to after authentication.
   * @param {Response} res - The response object to perform the redirect.
   * @returns {Promise<void>} Redirects to frontend with tokens or error.
   */
  @Public()
  @Get('ea/callback')
  @ApiOperation({ summary: 'EA OAuth callback' })
  @ApiQuery({ name: 'code', description: 'Authorization code from EA' })
  @ApiQuery({ name: 'state', description: 'State from EA' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to frontend' })
  async eaCallback(
    @Query('code') code: string,
    @Query('state') state?: string,
    @Query('error') providerError?: string,
    @Res() res?: Response,
  ) {
    const defaultProfileUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/profile`;
    const defaultCallbackUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/callback`;
    const defaultErrorUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;

    let linkUserId: string | undefined;
    let redirect = defaultProfileUrl;
    if (state) {
      const payload = this.oauthStateStore.verify(state);
      if (payload?.linkUserId) {
        linkUserId = payload.linkUserId;
      }
      if (payload?.redirect) {
        redirect = payload.redirect;
      }
      // A JWT-shaped state that fails verification is an expired/tampered account-link
      // attempt. Never fall back to login/new-user creation in that case — only opaque
      // (non-signed) state belongs to a genuine social sign-in.
      if (!payload && this.oauthStateStore.isSignedStateShape(state)) {
        return res?.redirect(
          `${defaultProfileUrl}?error=${encodeURIComponent(
            'Your linking session expired. Please try connecting the account again.',
          )}`,
        );
      }
    }

    if (providerError) {
      const friendlyMessage = providerError === 'access_denied' ? 'Authorization was cancelled.' : `Sign in was not completed: ${providerError}.`;
      const target = linkUserId ? redirect : defaultErrorUrl;
      return res?.redirect(`${target}?error=${encodeURIComponent(friendlyMessage)}`);
    }

    try {
      const result = await this.eaOAuthService.handleCallback(code, linkUserId);
      if (linkUserId) {
        return res?.redirect(`${redirect}?linked=success&provider=ea`);
      }
      const frontendUrl = redirect !== defaultProfileUrl ? redirect : defaultCallbackUrl;
      return res?.redirect(
        this.buildOAuthLoginRedirectUrl(
          frontendUrl,
          result.accessToken,
          result.refreshToken,
        ),
      );
    } catch (error) {
      let message = error?.message || 'EA authentication failed';
      if (typeof message === 'string' && (message.includes('status code 400') || message.includes('400'))) {
        message = 'Authorization was cancelled.';
      }
      const isAlreadyLinkedError = typeof message === 'string' && message.toLowerCase().includes('already linked');
      if (linkUserId || isAlreadyLinkedError) {
        return res?.redirect(`${redirect}?error=${encodeURIComponent(message)}`);
      }
      return res?.redirect(`${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error?error=${encodeURIComponent(message)}`);
    }
  }

  /**
   * Initiates PlayStation Network OAuth login flow.
   *
   * @function getPSNAuth
   * @param {string} [redirect] - Optional frontend URL to redirect to after authentication.
   * @param {Response} res - The response object to perform the redirect.
   * @returns {void} Redirects to PlayStation Network authorization page.
   */
  @Public()
  @Get('psn')
  @ApiOperation({ summary: 'Initiate PlayStation Network OAuth login' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to PlayStation Network authorization' })
  @ApiQuery({
    name: 'redirect',
    required: false,
    description: 'Ignored; use POST /auth/oauth/link-session to link accounts',
  })
  getPSNAuth(@Res() res?: Response) {
    const state = randomBytes(32).toString('hex');
    const authUrl = this.psnOAuthService.getAuthorizationUrl(state);
    return res?.redirect(authUrl);
  }

  /**
   * Handles PlayStation Network OAuth callback.
   *
   * @function psnCallback
   * @param {string} code - The authorization code from PlayStation Network.
   * @param {string} [redirect] - Optional frontend URL to redirect to after authentication.
   * @param {Response} res - The response object to perform the redirect.
   * @returns {Promise<void>} Redirects to frontend with tokens or error.
   */
  @Public()
  @Get('psn/callback')
  @ApiOperation({ summary: 'PlayStation Network OAuth callback' })
  @ApiQuery({ name: 'code', description: 'Authorization code from PlayStation Network' })
  @ApiQuery({ name: 'state', description: 'State from PSN' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to frontend' })
  async psnCallback(
    @Query('code') code: string,
    @Query('state') state?: string,
    @Query('error') providerError?: string,
    @Res() res?: Response,
  ) {
    const defaultProfileUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/profile`;
    const defaultCallbackUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/callback`;
    const defaultErrorUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;

    let linkUserId: string | undefined;
    let redirect = defaultProfileUrl;
    if (state) {
      const payload = this.oauthStateStore.verify(state);
      if (payload?.linkUserId) {
        linkUserId = payload.linkUserId;
      }
      if (payload?.redirect) {
        redirect = payload.redirect;
      }
      // A JWT-shaped state that fails verification is an expired/tampered account-link
      // attempt. Never fall back to login/new-user creation in that case — only opaque
      // (non-signed) state belongs to a genuine social sign-in.
      if (!payload && this.oauthStateStore.isSignedStateShape(state)) {
        return res?.redirect(
          `${defaultProfileUrl}?error=${encodeURIComponent(
            'Your linking session expired. Please try connecting the account again.',
          )}`,
        );
      }
    }

    if (providerError) {
      const friendlyMessage = providerError === 'access_denied' ? 'Authorization was cancelled.' : `Sign in was not completed: ${providerError}.`;
      const target = linkUserId ? redirect : defaultErrorUrl;
      return res?.redirect(`${target}?error=${encodeURIComponent(friendlyMessage)}`);
    }

    try {
      const result = await this.psnOAuthService.handleCallback(code, linkUserId);
      if (linkUserId) {
        return res?.redirect(`${redirect}?linked=success&provider=psn`);
      }
      const frontendUrl = redirect !== defaultProfileUrl ? redirect : defaultCallbackUrl;
      return res?.redirect(
        this.buildOAuthLoginRedirectUrl(
          frontendUrl,
          result.accessToken,
          result.refreshToken,
        ),
      );
    } catch (error) {
      let message = error?.message || 'PSN authentication failed';
      if (typeof message === 'string' && (message.includes('status code 400') || message.includes('400'))) {
        message = 'Authorization was cancelled.';
      }
      const isAlreadyLinkedError = typeof message === 'string' && message.toLowerCase().includes('already linked');
      if (linkUserId || isAlreadyLinkedError) {
        return res?.redirect(`${redirect}?error=${encodeURIComponent(message)}`);
      }
      return res?.redirect(`${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error?error=${encodeURIComponent(message)}`);
    }
  }
  /**
   * Initiates Steam OpenID login flow.
   *
   * @function getSteamAuth
   * @param {string} [redirect] - Optional frontend URL to redirect to after authentication.
   * @param {Response} res - The response object to perform the redirect.
   * @returns {void} Redirects to Steam authorization page.
   */
  @Public()
  @Get('steam')
  @ApiOperation({ summary: 'Initiate Steam OpenID login' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to Steam authorization' })
  @ApiQuery({
    name: 'redirect',
    required: false,
    description: 'Ignored; use POST /auth/oauth/link-session to link accounts',
  })
  getSteamAuth(@Res() res?: Response) {
    const state = randomBytes(32).toString('hex');
    const authUrl = this.steamOAuthService.getAuthorizationUrl(state);
    return res?.redirect(authUrl);
  }

  /**
   * Handles Steam OpenID callback.
   *
   * @function steamCallback
   * @param {Record<string, any>} query - All query parameters from Steam OpenID response.
   * @param {string} [redirect] - Optional frontend URL to redirect to after authentication.
   * @param {Response} res - The response object to perform the redirect.
   * @returns {Promise<void>} Redirects to frontend with tokens or error.
   */
  @Public()
  @Get('steam/callback')
  @ApiOperation({ summary: 'Steam OpenID callback' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to frontend' })
  async steamCallback(
    @Query() query: Record<string, any>,
    @Res() res?: Response,
  ) {
    const defaultProfileUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/profile`;
    const defaultCallbackUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/callback`;
    const defaultErrorUrl = `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;

    const state = query?.state as string | undefined;
    const providerError = query?.error as string | undefined;
    let linkUserId: string | undefined;
    let redirect = defaultProfileUrl;
    if (state) {
      const payload = this.oauthStateStore.verify(state);
      if (payload?.linkUserId) {
        linkUserId = payload.linkUserId;
      }
      if (payload?.redirect) {
        redirect = payload.redirect;
      }
      // A JWT-shaped state that fails verification is an expired/tampered account-link
      // attempt. Never fall back to login/new-user creation in that case — only opaque
      // (non-signed) state belongs to a genuine social sign-in.
      if (!payload && this.oauthStateStore.isSignedStateShape(state)) {
        return res?.redirect(
          `${defaultProfileUrl}?error=${encodeURIComponent(
            'Your linking session expired. Please try connecting the account again.',
          )}`,
        );
      }
    }

    if (providerError) {
      const friendlyMessage = providerError === 'access_denied' ? 'Authorization was cancelled.' : `Sign in was not completed: ${providerError}.`;
      const target = linkUserId ? redirect : defaultErrorUrl;
      return res?.redirect(`${target}?error=${encodeURIComponent(friendlyMessage)}`);
    }

    try {
      const result = await this.steamOAuthService.handleCallback(query, linkUserId);
      if (linkUserId) {
        return res?.redirect(`${redirect}?linked=success&provider=steam`);
      }
      return res?.redirect(
        this.buildOAuthLoginRedirectUrl(
          defaultCallbackUrl,
          result.accessToken,
          result.refreshToken,
        ),
      );
    } catch (error) {
      let message = error?.message || 'Steam authentication failed';
      if (typeof message === 'string' && (message.includes('status code 400') || message.includes('400'))) {
        message = 'Authorization was cancelled.';
      }
      const isAlreadyLinkedError = typeof message === 'string' && message.toLowerCase().includes('already linked');
      if (linkUserId || isAlreadyLinkedError) {
        return res?.redirect(`${redirect}?error=${encodeURIComponent(message)}`);
      }
      return res?.redirect(`${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error?error=${encodeURIComponent(message)}`);
    }
  }
}

