import {
  Controller,
  Post,
  Get,
  Body,
  Query,
  HttpCode,
  HttpStatus,
  UseGuards,
  UsePipes,
  Res,
  Redirect,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse as SwaggerApiResponse, ApiBearerAuth, ApiQuery, ApiBody, ApiConsumes } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthService } from './auth.service';
import { TwitchOAuthService } from './oauth/twitch-oauth.service';
import { DiscordOAuthService } from './oauth/discord-oauth.service';
import { EAOAuthService } from './oauth/ea-oauth.service';
import { PSNOAuthService } from './oauth/psn-oauth.service';
import { RegisterDto, registerSchema } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { ResendVerificationDto } from './dto/resend-verification.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { Public } from '../common/decorators/public.decorator';
import { AuthGuard } from '@nestjs/passport';
import { randomBytes } from 'crypto';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { ApiResponse } from '../common/interfaces/api-response.interface';
import { response } from '../common/utils/response.util';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly twitchOAuthService: TwitchOAuthService,
    private readonly discordOAuthService: DiscordOAuthService,
    private readonly eaOAuthService: EAOAuthService,
    private readonly psnOAuthService: PSNOAuthService,
  ) {}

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

  /**
   * Authenticates a user and returns JWT tokens.
   *
   * @function login
   * @param {LoginDto} request - The request object containing email and password.
   * @returns {Promise<ApiResponse<{accessToken: string, refreshToken: string, user: Object}>>} A promise resolving to an object containing access token, refresh token, and user data.
   */
  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login user' })
  @ApiBody({ type: LoginDto })
  @SwaggerApiResponse({ status: 200, description: 'Login successful' })
  @SwaggerApiResponse({ status: 401, description: 'Invalid credentials' })
  async login(@Body() request: LoginDto): Promise<ApiResponse<{ accessToken: string; refreshToken: string; user: any }>> {
    const result = await this.authService.login(request);
    return response(result, 'Login successful');
  }

  /**
   * Refreshes the access token using a refresh token.
   *
   * @function refresh
   * @param {RefreshTokenDto} request - The request object containing the refresh token.
   * @returns {Promise<ApiResponse<{accessToken: string, refreshToken: string}>>} A promise resolving to an object containing new access and refresh tokens.
   */
  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh access token' })
  @ApiBody({ type: RefreshTokenDto })
  @SwaggerApiResponse({ status: 200, description: 'Token refreshed successfully' })
  @SwaggerApiResponse({ status: 401, description: 'Invalid refresh token' })
  async refresh(@Body() request: RefreshTokenDto): Promise<ApiResponse<{ accessToken: string; refreshToken: string }>> {
    const result = await this.authService.refreshToken(request.refreshToken);
    return response(result, 'Token refreshed successfully');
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
  @ApiQuery({ name: 'redirect', required: false, description: 'Frontend redirect URL' })
  getTwitchAuth(@Query('redirect') redirect?: string, @Res() res?: Response) {
    const state = randomBytes(32).toString('hex');
    const authUrl = this.twitchOAuthService.getAuthorizationUrl(state);
    
    if (redirect) {
      // Store redirect URL in state or session (simplified - use session/redis in production)
      return res?.redirect(`${authUrl}&redirect=${encodeURIComponent(redirect)}`);
    }
    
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
  @ApiQuery({ name: 'redirect', required: false, description: 'Frontend redirect URL' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to frontend' })
  async twitchCallback(
    @Query('code') code: string,
    @Query('redirect') redirect?: string,
    @Res() res?: Response,
  ) {
    try {
      const result = await this.twitchOAuthService.handleCallback(code);
      const frontendUrl = redirect || `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/callback`;
      return res?.redirect(`${frontendUrl}?token=${result.accessToken}&refreshToken=${result.refreshToken}`);
    } catch (error) {
      const frontendUrl = redirect || `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;
      return res?.redirect(`${frontendUrl}?error=${encodeURIComponent(error.message)}`);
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
  @ApiQuery({ name: 'redirect', required: false, description: 'Frontend redirect URL' })
  getDiscordAuth(@Query('redirect') redirect?: string, @Res() res?: Response) {
    const state = randomBytes(32).toString('hex');
    const authUrl = this.discordOAuthService.getAuthorizationUrl(state);
    
    if (redirect) {
      return res?.redirect(`${authUrl}&redirect=${encodeURIComponent(redirect)}`);
    }
    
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
  @ApiQuery({ name: 'redirect', required: false, description: 'Frontend redirect URL' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to frontend' })
  async discordCallback(
    @Query('code') code: string,
    @Query('redirect') redirect?: string,
    @Res() res?: Response,
  ) {
    try {
      const result = await this.discordOAuthService.handleCallback(code);
      const frontendUrl = redirect || `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/callback`;
      return res?.redirect(`${frontendUrl}?token=${result.accessToken}&refreshToken=${result.refreshToken}`);
    } catch (error) {
      const frontendUrl = redirect || `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;
      return res?.redirect(`${frontendUrl}?error=${encodeURIComponent(error.message)}`);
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
  @ApiQuery({ name: 'redirect', required: false, description: 'Frontend redirect URL' })
  getEAAuth(@Query('redirect') redirect?: string, @Res() res?: Response) {
    const state = randomBytes(32).toString('hex');
    const authUrl = this.eaOAuthService.getAuthorizationUrl(state);
    
    if (redirect) {
      return res?.redirect(`${authUrl}&redirect=${encodeURIComponent(redirect)}`);
    }
    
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
  @ApiQuery({ name: 'redirect', required: false, description: 'Frontend redirect URL' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to frontend' })
  async eaCallback(
    @Query('code') code: string,
    @Query('redirect') redirect?: string,
    @Res() res?: Response,
  ) {
    try {
      const result = await this.eaOAuthService.handleCallback(code);
      const frontendUrl = redirect || `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/callback`;
      return res?.redirect(`${frontendUrl}?token=${result.accessToken}&refreshToken=${result.refreshToken}`);
    } catch (error) {
      const frontendUrl = redirect || `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;
      return res?.redirect(`${frontendUrl}?error=${encodeURIComponent(error.message)}`);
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
  @ApiQuery({ name: 'redirect', required: false, description: 'Frontend redirect URL' })
  getPSNAuth(@Query('redirect') redirect?: string, @Res() res?: Response) {
    const state = randomBytes(32).toString('hex');
    const authUrl = this.psnOAuthService.getAuthorizationUrl(state);
    
    if (redirect) {
      return res?.redirect(`${authUrl}&redirect=${encodeURIComponent(redirect)}`);
    }
    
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
  @ApiQuery({ name: 'redirect', required: false, description: 'Frontend redirect URL' })
  @SwaggerApiResponse({ status: 302, description: 'Redirects to frontend' })
  async psnCallback(
    @Query('code') code: string,
    @Query('redirect') redirect?: string,
    @Res() res?: Response,
  ) {
    try {
      const result = await this.psnOAuthService.handleCallback(code);
      const frontendUrl = redirect || `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/callback`;
      return res?.redirect(`${frontendUrl}?token=${result.accessToken}&refreshToken=${result.refreshToken}`);
    } catch (error) {
      const frontendUrl = redirect || `${process.env.FRONTEND_URL || 'http://localhost:3001'}/auth/error`;
      return res?.redirect(`${frontendUrl}?error=${encodeURIComponent(error.message)}`);
    }
  }
}

