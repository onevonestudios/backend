import {
  Controller,
  Get,
  Put,
  Post,
  Delete,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import type { Request } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiConsumes, ApiBody } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { UsersService } from './users.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { LinkPlatformDto } from './dto/link-platform.dto';
import { SetUserSkillTierDto } from './dto/set-user-skill-tier.dto';
import { BulkSetUserSkillTierDto } from './dto/bulk-set-skill-tier.dto';
import { BulkUserIdsDto } from './dto/bulk-user-ids.dto';
import { InviteAdminDto } from './dto/invite-admin.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { UserRole } from '@prisma/client';
import { RolePermissions } from '../common/permissions/role-permissions';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';

function apiPublicBase(req: Request): string {
  const xfProto = req.headers['x-forwarded-proto'];
  const proto =
    typeof xfProto === 'string' ? xfProto.split(',')[0]!.trim() : 'http';
  const xfHost = req.headers['x-forwarded-host'];
  const host =
    (typeof xfHost === 'string' ? xfHost.split(',')[0]!.trim() : null) ||
    req.headers.host ||
    'localhost:3000';
  return `${proto}://${host}`;
}

@ApiTags('Users')
@Controller('users')
@SkipThrottle()
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get current user profile' })
  @ApiResponse({ status: 200, description: 'Profile retrieved successfully' })
  async getMyProfile(@CurrentUser() user: any): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.getProfile(user.id);
    const roleRaw = (result as { role: string }).role;
    const role: UserRole =
      roleRaw === UserRole.ADMIN || roleRaw === UserRole.SUPER_ADMIN ? roleRaw : UserRole.USER;
    const permissions = RolePermissions[role];
    return response({ ...result, permissions }, 'Profile retrieved successfully');
  }

  /** Static path avoids `GET :id` matching `avatar-presets` as a user id. */
  @Public()
  @Get('presets/avatars')
  @ApiOperation({ summary: 'List platform preset avatars' })
  @ApiResponse({ status: 200, description: 'Presets retrieved successfully' })
  async getAvatarPresets(): Promise<
    ApiResponseInterface<Array<{ id: string; url: string; label: string; category: string }>>
  > {
    const result = this.usersService.listAvatarPresets();
    return response(result, 'Avatar presets retrieved successfully');
  }

  @Put('me/profile')
  @ApiOperation({ summary: 'Update current user profile' })
  @ApiResponse({ status: 200, description: 'Profile updated successfully' })
  async updateMyProfile(
    @CurrentUser() user: any,
    @Body() updateProfileDto: UpdateProfileDto,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.updateProfile(user.id, updateProfileDto);
    return response(result, 'Profile updated successfully');
  }

  @Post('me/avatar')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({ summary: 'Upload profile avatar image' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Avatar updated successfully' })
  async uploadMyAvatar(
    @CurrentUser() user: any,
    @UploadedFile() file: Express.Multer.File,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.uploadProfileAvatar(user.id, file);
    return response(result, 'Avatar updated successfully');
  }

  @Post('me/platforms')
  @ApiOperation({ summary: 'Link gaming platform to user account' })
  @ApiResponse({ status: 201, description: 'Platform linked successfully' })
  async linkPlatform(
    @CurrentUser() user: any,
    @Body() linkPlatformDto: LinkPlatformDto,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.linkGamingPlatform(user.id, linkPlatformDto);
    return response(result, 'Platform linked successfully');
  }

  @Delete('me/platforms/:linkId')
  @ApiOperation({ summary: 'Unlink gaming platform from user account' })
  @ApiResponse({ status: 200, description: 'Platform unlinked successfully' })
  async unlinkPlatform(
    @CurrentUser() user: any,
    @Param('linkId') linkId: string,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.unlinkGamingPlatform(user.id, linkId);
    return response(result, 'Platform unlinked successfully');
  }

  @Delete('me/oauth/:provider')
  @ApiOperation({ summary: 'Disconnect linked OAuth account (Twitch, YouTube, Discord, EA, PSN, Steam)' })
  @ApiResponse({ status: 200, description: 'Account disconnected successfully' })
  async unlinkOAuth(
    @CurrentUser() user: any,
    @Param('provider') provider: string,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.unlinkOAuthAccount(user.id, provider);
    return response(result, 'Account disconnected successfully');
  }

  @Post('me/request-deletion')
  @ApiOperation({ summary: 'Request account deletion (7-day grace period)' })
  @ApiResponse({ status: 200, description: 'Deletion requested; account will be deleted in 7 days' })
  async requestDeletion(@CurrentUser() user: any): Promise<ApiResponseInterface<{ deleteAt: string }>> {
    const result = await this.usersService.requestAccountDeletion(user.id);
    return response(result, 'Account deletion requested. You will be logged out. You can sign in within 7 days to cancel.');
  }

  @Post('me/cancel-deletion')
  @ApiOperation({ summary: 'Cancel pending account deletion' })
  @ApiResponse({ status: 200, description: 'Deletion cancelled' })
  async cancelDeletion(@CurrentUser() user: any): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.cancelAccountDeletion(user.id);
    return response(result, 'Account deletion cancelled');
  }

  @Post('invite')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.INVITE_ADMIN)
  @ApiOperation({ summary: 'Invite a new admin (Admin only)' })
  @ApiResponse({ status: 201, description: 'Invitation sent successfully' })
  async inviteAdmin(
    @CurrentUser() admin: any,
    @Body() dto: InviteAdminDto,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.inviteAdmin(admin.id, admin.role, dto);
    return response(result, 'Invitation sent successfully');
  }

  @Put('disable')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.DISABLE_USERS)
  @ApiOperation({ summary: 'Disable user(s) (Admin only)' })
  @ApiResponse({ status: 200, description: 'Users disabled' })
  async disableUsers(
    @CurrentUser() admin: any,
    @Body() dto: BulkUserIdsDto,
  ): Promise<ApiResponseInterface<{ updatedCount: number }>> {
    const result = await this.usersService.setUsersDisabled(admin.id, admin.role, dto.userIds, true);
    return response(result, 'Users disabled');
  }

  @Put('enable')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.DISABLE_USERS)
  @ApiOperation({ summary: 'Enable user(s) (Admin only)' })
  @ApiResponse({ status: 200, description: 'Users enabled' })
  async enableUsers(
    @CurrentUser() admin: any,
    @Body() dto: BulkUserIdsDto,
  ): Promise<ApiResponseInterface<{ updatedCount: number }>> {
    const result = await this.usersService.setUsersDisabled(admin.id, admin.role, dto.userIds, false);
    return response(result, 'Users enabled');
  }

  @Put('bulk/skill-tier')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.SET_USER_SKILL_TIER)
  @ApiOperation({ summary: 'Set skill tier for multiple users (Admin only)' })
  @ApiResponse({ status: 200, description: 'Skill tiers updated' })
  async setBulkUserSkillTier(
    @CurrentUser() admin: any,
    @Body() dto: BulkSetUserSkillTierDto,
  ): Promise<ApiResponseInterface<{ updatedCount: number }>> {
    const result = await this.usersService.setBulkUserSkillTier(admin.id, dto);
    return response(result, 'Skill tiers updated');
  }

  @Put(':id')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.EDIT_USERS)
  @ApiOperation({ summary: 'Update user details (Admin only)' })
  @ApiResponse({ status: 200, description: 'User updated successfully' })
  async updateUser(
    @Param('id') id: string,
    @CurrentUser() admin: any,
    @Body() dto: UpdateUserDto,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.updateUser(admin.id, admin.role, id, dto);
    return response(result, 'User updated successfully');
  }

  @Public()
  @Get(':id/public')
  @ApiOperation({ summary: 'Get public user profile by ID' })
  @ApiResponse({ status: 200, description: 'Public user profile retrieved successfully' })
  async getPublicUserById(
    @Param('id') id: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const result = await this.usersService.getPublicProfile(id);
    return response(result, 'Public user profile retrieved successfully');
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get user by ID' })
  @ApiResponse({ status: 200, description: 'User retrieved successfully' })
  async getUserById(@Param('id') id: string) {
    return this.usersService.getUserById(id);
  }

  @Put(':id/skill-tier')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.SET_USER_SKILL_TIER)
  @ApiOperation({ summary: 'Set user skill tier (Admin only)' })
  @ApiResponse({ status: 200, description: 'User skill tier set successfully' })
  async setUserSkillTier(
    @Param('id') id: string,
    @CurrentUser() admin: any,
    @Body() dto: SetUserSkillTierDto,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.setUserSkillTier(id, admin.id, dto);
    return response(result, 'User skill tier set successfully');
  }

  @Get()
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_USERS)
  @ApiOperation({ summary: 'Get all users (Admin only)' })
  @ApiResponse({ status: 200, description: 'Users retrieved successfully' })
  async getAllUsers(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('role') role?: string,
    @Query('skillTier') skillTier?: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('registeredInSeasonId') registeredInSeasonId?: string,
  ) {
    return this.usersService.getAllUsers(
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 20,
      (role || skillTier || search || status || registeredInSeasonId)
        ? {
            role: role || undefined,
            skillTier: skillTier || undefined,
            search: search || undefined,
            status: (status === 'active' || status === 'disabled' || status === 'pending_deletion' || status === 'deleted') ? status : undefined,
            registeredInSeasonId: registeredInSeasonId?.trim() || undefined,
          }
        : undefined,
    );
  }

  @Delete()
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.DELETE_ADMIN)
  @ApiOperation({ summary: 'Delete user(s) (Admin only)' })
  @ApiResponse({ status: 200, description: 'Users deleted' })
  async deleteUsers(
    @CurrentUser() admin: any,
    @Body() dto: BulkUserIdsDto,
  ): Promise<ApiResponseInterface<{ deletedCount: number }>> {
    const result = await this.usersService.deleteUsers(admin.id, admin.role, dto.userIds);
    return response(result, 'Users deleted');
  }

  @Get('me/calendar-feed')
  @ApiOperation({
    summary: 'Get calendar subscription URLs (opaque feed key, not a session JWT)',
  })
  @ApiResponse({ status: 200, description: 'Subscription URLs' })
  async getMyCalendarFeed(
    @CurrentUser() user: { id: string },
    @Req() req: Request,
  ): Promise<
    ApiResponseInterface<{
      subscribeUrl: string;
      webcalUrl: string;
      googleCalendarUrl: string;
      outlookUrl: string;
      downloadUrl: string;
    }>
  > {
    const token = await this.usersService.ensureIcalFeedToken(user.id);
    const base = apiPublicBase(req);
    const subscribeUrl = `${base}/api/v1/leagues/me/calendar/subscribe?key=${encodeURIComponent(token)}`;
    return response(
      {
        subscribeUrl,
        webcalUrl: subscribeUrl.replace(/^https?:\/\//i, 'webcal://'),
        googleCalendarUrl: `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(subscribeUrl)}`,
        outlookUrl: `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(subscribeUrl)}&name=OneVOne`,
        downloadUrl: subscribeUrl,
      },
      'Calendar feed URLs',
    );
  }

  @Post('me/calendar-feed/rotate')
  @ApiOperation({ summary: 'Rotate calendar feed key (invalidates old subscription URLs)' })
  @ApiResponse({ status: 200, description: 'New subscription URLs' })
  async rotateMyCalendarFeed(
    @CurrentUser() user: { id: string },
    @Req() req: Request,
  ): Promise<
    ApiResponseInterface<{
      subscribeUrl: string;
      webcalUrl: string;
      googleCalendarUrl: string;
      outlookUrl: string;
      downloadUrl: string;
    }>
  > {
    const token = await this.usersService.rotateIcalFeedToken(user.id);
    const base = apiPublicBase(req);
    const subscribeUrl = `${base}/api/v1/leagues/me/calendar/subscribe?key=${encodeURIComponent(token)}`;
    return response(
      {
        subscribeUrl,
        webcalUrl: subscribeUrl.replace(/^https?:\/\//i, 'webcal://'),
        googleCalendarUrl: `https://calendar.google.com/calendar/render?cid=${encodeURIComponent(subscribeUrl)}`,
        outlookUrl: `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(subscribeUrl)}&name=OneVOne`,
        downloadUrl: subscribeUrl,
      },
      'Calendar feed key rotated',
    );
  }
}

