import {
  Controller,
  Get,
  Put,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { UsersService } from './users.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { LinkPlatformDto } from './dto/link-platform.dto';
import { SetUserSkillTierDto } from './dto/set-user-skill-tier.dto';
import { BulkUserIdsDto } from './dto/bulk-user-ids.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole } from '@prisma/client';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';

@ApiTags('Users')
@Controller('users')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get current user profile' })
  @ApiResponse({ status: 200, description: 'Profile retrieved successfully' })
  async getMyProfile(@CurrentUser() user: any): Promise<ApiResponseInterface<any>> {
    const result = await this.usersService.getProfile(user.id);
    return response(result, 'Profile retrieved successfully');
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

  @Get(':id')
  @ApiOperation({ summary: 'Get user by ID' })
  @ApiResponse({ status: 200, description: 'User retrieved successfully' })
  async getUserById(@Param('id') id: string) {
    return this.usersService.getUserById(id);
  }

  @Put(':id/skill-tier')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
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

  @Put('disable')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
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
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Enable user(s) (Admin only)' })
  @ApiResponse({ status: 200, description: 'Users enabled' })
  async enableUsers(
    @CurrentUser() admin: any,
    @Body() dto: BulkUserIdsDto,
  ): Promise<ApiResponseInterface<{ updatedCount: number }>> {
    const result = await this.usersService.setUsersDisabled(admin.id, admin.role, dto.userIds, false);
    return response(result, 'Users enabled');
  }

  @Get()
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Get all users (Admin only)' })
  @ApiResponse({ status: 200, description: 'Users retrieved successfully' })
  async getAllUsers(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('role') role?: string,
    @Query('skillTier') skillTier?: string,
    @Query('search') search?: string,
  ) {
    return this.usersService.getAllUsers(
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 20,
      (role || skillTier || search) ? { role: role || undefined, skillTier: skillTier || undefined, search: search || undefined } : undefined,
    );
  }
}

