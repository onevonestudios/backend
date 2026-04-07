import { Controller, Get, Post, Param, Query, Body, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { PromotionRelegationService } from './promotion-relegation.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole } from '@prisma/client';
import { response } from '../common/utils/response.util';
import { BulkProcessSeasonEndDto, bulkProcessSeasonEndSchema } from './dto/bulk-process.dto';

@ApiTags('Promotion & Relegation')
@Controller('promotion-relegation')
export class PromotionRelegationController {
  constructor(
    private readonly promotionRelegationService: PromotionRelegationService,
  ) {}

  @Post('seasons/bulk-process')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_PROMOTION_RELEGATION)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Bulk process season end (Admin only)' })
  @ApiResponse({ status: 200, description: 'Bulk season end processed' })
  async processSeasonEndBulk(@Body() body: unknown) {
    const dto = bulkProcessSeasonEndSchema.parse(body) as BulkProcessSeasonEndDto;
    const data = await this.promotionRelegationService.processSeasonEndBulk(dto.seasonIds);
    const message =
      data.failed === 0
        ? `${data.processed} season(s) processed successfully`
        : `${data.processed} succeeded, ${data.failed} failed`;
    return response(data, message);
  }

  @Post('seasons/:seasonId/process')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_PROMOTION_RELEGATION)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary:
      'Process season end and promotion/relegation (Admin only). Use ?reprocess=true after a season is already COMPLETED to replay history and remint OWNED earned cards.',
  })
  @ApiResponse({ status: 200, description: 'Season end processed successfully' })
  async processSeasonEnd(
    @Param('seasonId') seasonId: string,
    @Query('reprocess') reprocess?: string,
  ) {
    const data = await this.promotionRelegationService.processSeasonEnd(seasonId, {
      reprocess: reprocess === 'true' || reprocess === '1',
    });
    return response(data, data.message ?? 'Season end processed successfully');
  }

  @Get('eligibility')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get my season eligibility (optional forSeasonId; else earliest DRAFT then ACTIVE)' })
  @ApiResponse({ status: 200, description: 'Eligibility for the resolved season' })
  async getMyEligibility(
    @CurrentUser() user: any,
    @Query('forSeasonId') forSeasonId?: string,
  ) {
    const data = await this.promotionRelegationService.getMyEligibility(user.id, forSeasonId);
    return response(
      data,
      data ? 'Eligibility retrieved' : 'No season found for eligibility',
    );
  }

  @Get('history')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get promotion/relegation history' })
  @ApiResponse({ status: 200, description: 'History retrieved successfully' })
  async getPromotionHistory(
    @CurrentUser() user: any,
    @Query('seasonId') seasonId?: string,
  ) {
    const data = await this.promotionRelegationService.getPromotionHistory({ userId: user.id, seasonId });
    return response(data, 'History retrieved successfully');
  }

  @Get('history/all')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_PROMOTION_RELEGATION)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get all promotion/relegation history (Admin only, paginated)' })
  @ApiResponse({ status: 200, description: 'History retrieved successfully' })
  async getAllPromotionHistory(
    @Query('userId') userId?: string,
    @Query('seasonId') seasonId?: string,
    @Query('topLevelSeasonId') topLevelSeasonId?: string,
    @Query('type') type?: string,
    @Query('leagueId') leagueId?: string,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('playerSearch') playerSearch?: string,
    @Query('page') pageStr?: string,
    @Query('limit') limitStr?: string,
  ) {
    const page = pageStr != null ? parseInt(pageStr, 10) : undefined;
    const limit = limitStr != null ? parseInt(limitStr, 10) : undefined;
    const data = await this.promotionRelegationService.getPromotionHistory({
      userId,
      seasonId,
      topLevelSeasonId,
      type: type as 'PROMOTION' | 'RELEGATION' | undefined,
      leagueId,
      dateFrom,
      dateTo,
      playerSearch,
      page: Number.isFinite(page) ? page : undefined,
      limit: Number.isFinite(limit) ? limit : undefined,
    });
    return response(data, 'History retrieved successfully');
  }
}

