import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../database/prisma.service';
import { ProfileDisplayNameService } from '../database/profile-display-name.service';
import { ConfigService } from '../config/config.service';
import { RegisterDto } from './dto/register.dto';
import { RegisterFcMobileDto } from './dto/register-fc-mobile.dto';
import { LoginDto } from './dto/login.dto';
import { fcMobileDisplayNameSeed } from './phone.util';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
// DTOs
import { CompleteSetupDto } from './dto/complete-setup.dto';
import { SetPasswordDto } from './dto/set-password.dto';
import { randomBytes, createHash, randomUUID } from 'crypto';
import {
  UserCreatedEvent,
  PasswordResetRequestedEvent,
} from '../common/events';
import { hashOtp, verifyOtp } from '../common/utils/otp.util';
import { emailWhereInsensitive, normalizeAuthEmail } from './auth-email.util';
import { AnalyticsService } from '../analytics/analytics.service';
import { RefreshSessionService } from './refresh-session.service';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private configService: ConfigService,
    private eventEmitter: EventEmitter2,
    private profileDisplayName: ProfileDisplayNameService,
    private analytics: AnalyticsService,
    private refreshSessionService: RefreshSessionService,
  ) {}

  /**
   * Register a new user
   * 
   * @param {RegisterDto} registerDto - Registration data
   * @returns {Promise<{user: {id: string, email: string | null, displayName: string | null, emailVerified: boolean}}>} User data
   * @throws {ConflictException} If user already exists
   */
  async register(registerDto: RegisterDto): Promise<{ user: { id: string; email: string | null; displayName: string | null; emailVerified: boolean } }> {
    const { email, password, displayName } = registerDto;
    const normalizedEmail = normalizeAuthEmail(email);

    // Check if user already exists
    const existingUser = await this.prisma.user.findFirst({
      where: { email: emailWhereInsensitive(email) },
    });

    if (existingUser) {
      const deleteRequestedAt = (existingUser as { deleteRequestedAt?: Date | null }).deleteRequestedAt;
      const deletedAt = (existingUser as { deletedAt?: Date | null }).deletedAt;
      if (deleteRequestedAt && !deletedAt) {
        const deleteAt = new Date(deleteRequestedAt.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
        throw new ConflictException({
          message: 'An account with this email is scheduled for deletion. Sign in to cancel.',
          code: 'ACCOUNT_PENDING_DELETION',
          deleteAt,
        });
      }
      throw new ConflictException('User with this email already exists');
    }

    const displayNameTaken = await this.profileDisplayName.isTaken(displayName);
    if (displayNameTaken) {
      throw new ConflictException('This EA / PSN ID is already taken');
    }

    // Hash password
    const passwordHash = await bcrypt.hash(password, 12);

    // Generate email verification OTP (6-digit code)
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    // Create user and profile
    const user = await this.prisma.user.create({
      data: {
        email: normalizedEmail,
        password: passwordHash,
        profile: {
          create: {
            displayName,
          },
        },
      },
      include: {
        profile: true,
      },
    });

    // Create OTP record (store hashed code for security)
    const codeHash = await hashOtp(otpCode);
    await this.prisma.otp.create({
      data: {
        userId: user.id,
        email: user.email || undefined,
        code: codeHash,
        type: 'EMAIL_VERIFICATION',
        expiresAt,
      },
    });

    // Emit user created event (pass plaintext OTP for email - not stored)
    this.eventEmitter.emit(
      'user.created',
      new UserCreatedEvent(user, otpCode),
    );

    this.analytics.capture(user.id, 'User Registered', {
      method: 'email',
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        displayName: user.profile?.displayName ?? null,
        emailVerified: user.emailVerified,
      },
    };
  }

  /**
   * FC Mobile signup: email + password.
   * Phone and in-game name are collected on the Play onboarding list.
   */
  async registerFcMobile(
    dto: RegisterFcMobileDto,
  ): Promise<{
    user: {
      id: string;
      email: string | null;
      phone: string | null;
      displayName: string | null;
      emailVerified: boolean;
    };
  }> {
    const { email, password } = dto;
    const normalizedEmail = normalizeAuthEmail(email);

    const existingEmail = await this.prisma.user.findFirst({
      where: { email: emailWhereInsensitive(email) },
    });
    if (existingEmail) {
      const deleteRequestedAt = (existingEmail as { deleteRequestedAt?: Date | null })
        .deleteRequestedAt;
      const deletedAt = (existingEmail as { deletedAt?: Date | null }).deletedAt;
      if (deleteRequestedAt && !deletedAt) {
        const deleteAt = new Date(
          deleteRequestedAt.getTime() + 7 * 24 * 60 * 60 * 1000,
        ).toISOString();
        throw new ConflictException({
          message:
            'An account with this email is scheduled for deletion. Sign in to cancel.',
          code: 'ACCOUNT_PENDING_DELETION',
          deleteAt,
        });
      }
      throw new ConflictException('User with this email already exists');
    }

    const displayName = await this.profileDisplayName.allocateUnique(
      fcMobileDisplayNameSeed(normalizedEmail),
    );

    const passwordHash = await bcrypt.hash(password, 12);
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    const user = await this.prisma.user.create({
      data: {
        email: normalizedEmail,
        password: passwordHash,
        fcMobileWelcomePending: true,
        profile: {
          create: {
            displayName,
          },
        },
      },
      include: {
        profile: true,
      },
    });

    const codeHash = await hashOtp(otpCode);
    await this.prisma.otp.create({
      data: {
        userId: user.id,
        email: user.email || undefined,
        code: codeHash,
        type: 'EMAIL_VERIFICATION',
        expiresAt,
      },
    });

    this.eventEmitter.emit('user.created', new UserCreatedEvent(user, otpCode));
    this.analytics.capture(user.id, 'User Registered', {
      method: 'fc-mobile',
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        phone: user.phone ?? null,
        displayName: user.profile?.displayName ?? null,
        emailVerified: user.emailVerified,
      },
    };
  }

  /**
   * Authenticate user and generate tokens
   * 
   * @param {LoginDto} loginDto - Login credentials
   * @returns {Promise<{accessToken: string, refreshToken: string, user: any}>} Authentication tokens and user data
   * @throws {UnauthorizedException} If credentials are invalid or email not verified
   */
  async login(loginDto: LoginDto): Promise<{ accessToken: string; refreshToken: string; user: any }> {
    const { email, password } = loginDto;

    const user = await this.prisma.user.findFirst({
      where: { email: emailWhereInsensitive(email) },
      include: { profile: true },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (!user.password) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid credentials');
    }

    if (!user.emailVerified) {
      throw new UnauthorizedException('Please verify your email before logging in');
    }

    if (user.disabledAt) {
      throw new UnauthorizedException('Account is disabled');
    }

    const deletedAt = (user as { deletedAt?: Date | null }).deletedAt;
    if (deletedAt) {
      throw new UnauthorizedException('Account has been deleted');
    }

    const tokens = await this.refreshSessionService.issueNewSession(user.id, user.email || '');

    this.analytics.capture(user.id, 'User Logged In', {
      method: 'email',
    });

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.profile?.displayName ?? null,
        role: user.role,
        emailVerified: user.emailVerified,
      },
    };
  }

  /**
   * Verify user email address using OTP code
   * 
   * @param {VerifyEmailDto} verifyEmailDto - Email and OTP code
   * @returns {Promise<null>} No return value on success
   * @throws {BadRequestException} If OTP is invalid or expired
   */
  async verifyEmail(verifyEmailDto: VerifyEmailDto): Promise<null> {
    const { email, otp } = verifyEmailDto;

    const user = await this.prisma.user.findFirst({
      where: { email: emailWhereInsensitive(email) },
    });

    if (!user) {
      throw new BadRequestException('Invalid email address');
    }

    // Find valid, unused OTP records for this user (code is hashed, so we verify separately)
    const otpRecords = await this.prisma.otp.findMany({
      where: {
        userId: user.id,
        type: 'EMAIL_VERIFICATION',
        used: false,
        expiresAt: {
          gt: new Date(),
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    let otpRecord: (typeof otpRecords)[0] | null = null;
    for (const r of otpRecords) {
      if (await verifyOtp(otp, r.code)) {
        otpRecord = r;
        break;
      }
    }

    if (!otpRecord) {
      throw new BadRequestException('Invalid or expired OTP code');
    }

    // Mark OTP as used and verify user email
    await this.prisma.$transaction([
      this.prisma.otp.update({
        where: { id: otpRecord.id },
        data: { used: true },
      }),
      this.prisma.user.update({
        where: { id: user.id },
        data: { emailVerified: true },
      }),
    ]);

    // Email verified successfully - no data to return
    return null;
  }

  /**
   * Resend email verification OTP
   * 
   * @param {string} email - User email address
   * @returns {Promise<null>} No return value on success
   * @throws {BadRequestException} If email is invalid or user already verified
   */
  async resendVerificationOtp(email: string): Promise<null> {
    const user = await this.prisma.user.findFirst({
      where: { email: emailWhereInsensitive(email) },
    });

    if (!user) {
      // Don't reveal if user exists for security
      return null;
    }

    if (user.emailVerified) {
      throw new BadRequestException('Email is already verified');
    }

    // Generate new OTP
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    // Create new OTP record (store hashed code for security)
    const codeHash = await hashOtp(otpCode);
    await this.prisma.otp.create({
      data: {
        userId: user.id,
        email: user.email || undefined,
        code: codeHash,
        type: 'EMAIL_VERIFICATION',
        expiresAt,
      },
    });

    // Emit event to trigger email sending (pass plaintext OTP - not stored)
    this.eventEmitter.emit(
      'user.created',
      new UserCreatedEvent(user, otpCode),
    );

    return null;
  }

  /**
   * Refresh access token using refresh token
   * 
   * @param {string} refreshToken - Refresh token
   * @returns {Promise<{accessToken: string, refreshToken: string}>} New tokens
   * @throws {UnauthorizedException} If refresh token is invalid or expired
   */
  async refreshToken(refreshToken: string): Promise<{ accessToken: string; refreshToken: string }> {
    let payload: { sub: string; email?: string; jti?: string; fam?: string };
    try {
      payload = await this.jwtService.verifyAsync(refreshToken, {
        secret: this.configService.jwt.refreshSecret,
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (!payload.sub || !payload.jti || !payload.fam) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.disabledAt) {
      throw new UnauthorizedException('Account is disabled');
    }

    const deletedAt = (user as { deletedAt?: Date | null }).deletedAt;
    if (deletedAt) {
      throw new UnauthorizedException('Account has been deleted');
    }

    const email = user.email || '';
    const fam = payload.fam;
    const jti = payload.jti;
    const revokedAt = new Date();

    const rotated = await this.prisma.$transaction(async (tx) => {
      const family = await tx.refreshTokenFamily.findFirst({
        where: { id: fam, userId: payload.sub },
      });

      if (!family || family.revokedAt) {
        throw new UnauthorizedException('Invalid refresh token');
      }

      if (family.currentJti !== jti) {
        await tx.refreshTokenFamily.update({
          where: { id: family.id },
          data: { revokedAt },
        });
        throw new UnauthorizedException('Invalid refresh token');
      }

      const newJti = randomUUID();
      await tx.refreshTokenFamily.update({
        where: { id: family.id },
        data: { currentJti: newJti },
      });

      return { familyId: family.id, newJti, email };
    });

    return this.refreshSessionService.signPair(payload.sub, rotated.email, rotated.familyId, rotated.newJti);
  }

  /**
   * Request password reset
   * 
   * @param {ForgotPasswordDto} forgotPasswordDto - User email
   * @returns {Promise<null>} Always returns null (security: doesn't reveal if user exists)
   */
  async forgotPassword(forgotPasswordDto: ForgotPasswordDto): Promise<null> {
    const { email } = forgotPasswordDto;

    const user = await this.prisma.user.findFirst({
      where: { email: emailWhereInsensitive(email) },
    });

    if (!user) {
      // Don't reveal if user exists - return null to indicate no action taken
      return null;
    }

    const passwordResetToken = randomBytes(32).toString('hex');
    const passwordResetExpires = new Date(Date.now() + 3600000); // 1 hour

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordResetToken,
        passwordResetExpires,
      },
    });

    // Emit password reset requested event
    const canonicalEmail = user.email ?? normalizeAuthEmail(email);
    this.eventEmitter.emit(
      'password.reset.requested',
      new PasswordResetRequestedEvent(user.id, canonicalEmail, passwordResetToken),
    );

    // Password reset email sent - no data to return
    return null;
  }

  /**
   * Reset user password
   * 
   * @param {ResetPasswordDto} resetPasswordDto - Reset token and new password
   * @returns {Promise<null>} No return value on success
   * @throws {BadRequestException} If token is invalid or expired
   */
  async resetPassword(resetPasswordDto: ResetPasswordDto): Promise<null> {
    const { token, password } = resetPasswordDto;

    const user = await this.prisma.user.findFirst({
      where: {
        passwordResetToken: token,
        passwordResetExpires: {
          gt: new Date(),
        },
      },
    });

    if (!user) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const passwordHash = await bcrypt.hash(password, 12);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        password: passwordHash,
        passwordResetToken: null,
        passwordResetExpires: null,
      },
    });

    // Password reset successfully - no data to return
    return null;
  }

  /**
   * Complete account setup for invited admins
   */
  async completeSetup(dto: CompleteSetupDto) {
    const hashedToken = createHash('sha256').update(dto.token).digest('hex');

    const user = await this.prisma.user.findFirst({
      where: {
        passwordResetToken: hashedToken,
        passwordResetExpires: { gt: new Date() },
      },
    });

    if (!user) {
      throw new BadRequestException('Invalid or expired invitation token');
    }

    const hashedPassword = await bcrypt.hash(dto.password, 10);

    const updatedUser = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        emailVerified: true,
        passwordResetToken: null,
        passwordResetExpires: null,
      },
      include: { profile: true },
    });

    const tokens = await this.refreshSessionService.issueNewSession(updatedUser.id, updatedUser.email || '');

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: updatedUser.id,
        email: updatedUser.email,
        displayName: updatedUser.profile?.displayName ?? null,
        role: updatedUser.role,
        emailVerified: updatedUser.emailVerified,
      },
    };
  }

  /**
   * Set password for the current user (e.g. after OAuth sign-up so they can sign in with email if they unlink).
   * Only allowed when the user has no password set.
   */
  async setPassword(userId: string, dto: SetPasswordDto): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, password: true },
    });

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    if (user.password) {
      throw new BadRequestException(
        'Account already has a password. Use Forgot password to change it.',
      );
    }

    const passwordHash = await bcrypt.hash(dto.password, 12);
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: passwordHash },
    });
  }

  /** Drop this account from the FC Mobile “players online” count. */
  async clearFcMobilePresence(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { fcMobileLastSeenAt: null },
    });
  }
}

