import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { RankingService } from './ranking.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { response } from '../common/utils/response.util';
import { UpdateRankThresholdsDto } from './dto/update-rank-thresholds.dto';

@ApiTags('Ranking')
@Controller('ranking')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class RankingController {
  constructor(private readonly rankingService: RankingService) {}

  @Get('thresholds')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.SET_USER_SKILL_TIER)
  @ApiOperation({ summary: 'Get rank thresholds (Admin only)' })
  @ApiResponse({ status: 200, description: 'Rank thresholds retrieved successfully' })
  async getThresholds() {
    const data = await this.rankingService.getThresholds();
    return response(data, 'Rank thresholds retrieved successfully');
  }

  @Put('thresholds')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.SET_USER_SKILL_TIER)
  @ApiOperation({ summary: 'Update rank thresholds (Admin only)' })
  @ApiResponse({ status: 200, description: 'Rank thresholds updated successfully' })
  async updateThresholds(@Body() dto: UpdateRankThresholdsDto) {
    const data = await this.rankingService.updateThresholds(dto.thresholds);
    return response(data, 'Rank thresholds updated successfully');
  }
}
