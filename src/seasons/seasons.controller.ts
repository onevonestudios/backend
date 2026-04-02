import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { SeasonsService } from './seasons.service';
import { CreateSeasonDto } from './dto/create-season.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { UserRole } from '@prisma/client';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { createSeasonSchema } from './dto/create-season.dto';
import { updateSeasonSchema } from './dto/update-season.dto';
import type { UpdateSeasonDto } from './dto/update-season.dto';
import { updateSeasonTierSchema } from './dto/update-season-tier.dto';
import type { UpdateSeasonTierDto } from './dto/update-season-tier.dto';
import { SeasonPeriodStatus } from '@prisma/client';

@ApiTags('Seasons')
@Controller('seasons')
export class SeasonsController {
  constructor(private readonly seasonsService: SeasonsService) {}

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.CREATE_SEASON)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Create a new season with tiers and division leagues (Admin only)' })
  @ApiResponse({ status: 201, description: 'Season created with all leagues in DRAFT' })
  async create(
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<any>> {
    const dto = createSeasonSchema.parse(body) as CreateSeasonDto;
    const season = await this.seasonsService.create(dto, user.id);
    return response(season, 'Season created successfully');
  }

  @Get('divisions')
  @ApiOperation({ summary: 'List active divisions' })
  @ApiResponse({ status: 200, description: 'Active divisions retrieved successfully' })
  async getDivisions(): Promise<ApiResponseInterface<any>> {
    const data = await this.seasonsService.getDivisions();
    return response(data, 'Divisions retrieved successfully');
  }

  @Get()
  @ApiOperation({ summary: 'List all seasons' })
  @ApiResponse({ status: 200, description: 'Seasons retrieved successfully' })
  async findAll(
    @Query('status') status?: SeasonPeriodStatus,
    @Query('year') year?: string,
  ): Promise<ApiResponseInterface<any>> {
    const filters: { status?: SeasonPeriodStatus; year?: number } = {};
    if (status) filters.status = status;
    if (year != null) filters.year = parseInt(year, 10);
    const data = await this.seasonsService.findAll(filters);
    return response(data, 'Seasons retrieved successfully');
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get season by ID with tiers and league count' })
  @ApiResponse({ status: 200, description: 'Season retrieved successfully' })
  async findById(@Param('id') id: string): Promise<ApiResponseInterface<any>> {
    const data = await this.seasonsService.findById(id);
    return response(data, 'Season retrieved successfully');
  }

  @Get(':id/tiers')
  @ApiOperation({ summary: 'Get tiers for a season' })
  @ApiResponse({ status: 200, description: 'Tiers retrieved successfully' })
  async getTiers(@Param('id') id: string): Promise<ApiResponseInterface<any>> {
    const data = await this.seasonsService.getTiers(id);
    return response(data, 'Tiers retrieved successfully');
  }

  @Patch(':id/tiers/:tierId')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.EDIT_SEASON_TIER)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Update season tier pricing (Admin only)' })
  @ApiResponse({ status: 200, description: 'Tier updated successfully' })
  async updateTier(
    @Param('id') seasonId: string,
    @Param('tierId') tierId: string,
    @Body() body: unknown,
  ): Promise<ApiResponseInterface<any>> {
    const dto = updateSeasonTierSchema.parse(body) as UpdateSeasonTierDto;
    const data = await this.seasonsService.updateTier(seasonId, tierId, dto);
    return response(data, 'Tier updated successfully');
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.EDIT_SEASON)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Update season (e.g. status) (Admin only)' })
  @ApiResponse({ status: 200, description: 'Season updated successfully' })
  async update(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<{ id: string; name: string; status: SeasonPeriodStatus }>> {
    const dto = updateSeasonSchema.parse(body) as UpdateSeasonDto;
    const payload = {
      ...(dto.name !== undefined && { name: dto.name }),
      ...(dto.startDate !== undefined && { startDate: new Date(dto.startDate) }),
      ...(dto.endDate !== undefined && { endDate: new Date(dto.endDate) }),
      ...(dto.status !== undefined && { status: dto.status }),
    };
    const data = await this.seasonsService.update(id, payload, user.id);
    return response(data, 'Season updated successfully');
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.DELETE_SEASON)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Delete a season and all associated data (Admin only)' })
  @ApiResponse({ status: 200, description: 'Season deleted successfully' })
  @ApiResponse({
    status: 400,
    description: 'Season is active (in progress) or ended; only draft seasons can be deleted',
  })
  async delete(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<any>> {
    const data = await this.seasonsService.delete(id, user.id);
    return response(data, 'Season deleted successfully');
  }
}
