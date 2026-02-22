import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { AnnouncementsService } from './announcements.service';
import { createAnnouncementSchema } from './dto/create-announcement.dto';
import type { CreateAnnouncementDto } from './dto/create-announcement.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole } from '@prisma/client';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { AnnouncementScope } from '@prisma/client';

@ApiTags('Announcements')
@Controller('announcements')
export class AnnouncementsController {
  constructor(private readonly announcementsService: AnnouncementsService) {}

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Create announcement (Admin only)' })
  @ApiResponse({ status: 201, description: 'Announcement created' })
  async create(
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<unknown>> {
    const dto = createAnnouncementSchema.parse(body) as CreateAnnouncementDto;
    const data = await this.announcementsService.create(dto, user.id);
    return response(data, 'Announcement created successfully');
  }

  @Get('admin')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List all announcements for admin' })
  @ApiResponse({ status: 200, description: 'Announcements list' })
  async findAllAdmin(
    @Query('leagueId') leagueId?: string,
    @Query('scope') scope?: AnnouncementScope,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.announcementsService.findAllAdmin(leagueId, scope);
    return response(data, 'Announcements retrieved successfully');
  }

  @Get('for-dashboard')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List announcements for dashboard' })
  @ApiResponse({ status: 200, description: 'Announcements for current user' })
  async findForDashboard(
    @Query('leagueId') leagueId?: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.announcementsService.findForUser({ leagueId });
    return response(data, 'Announcements retrieved successfully');
  }

  @Get('for-league/:leagueId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List announcements for a league page' })
  @ApiResponse({ status: 200, description: 'Announcements for league' })
  async findForLeague(
    @Param('leagueId') leagueId: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.announcementsService.findForLeague(leagueId);
    return response(data, 'Announcements retrieved successfully');
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Delete announcement (Admin only)' })
  @ApiResponse({ status: 200, description: 'Announcement deleted' })
  async delete(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<unknown>> {
    await this.announcementsService.delete(id, user.id);
    return response({}, 'Announcement deleted successfully');
  }
}
