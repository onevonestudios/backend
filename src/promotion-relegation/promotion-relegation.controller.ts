import { Controller, Get, Post, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { PromotionRelegationService } from './promotion-relegation.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole } from '@prisma/client';

@ApiTags('Promotion & Relegation')
@Controller('promotion-relegation')
export class PromotionRelegationController {
  constructor(
    private readonly promotionRelegationService: PromotionRelegationService,
  ) {}

  @Post('seasons/:seasonId/process')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Process season end and promotion/relegation (Admin only)' })
  @ApiResponse({ status: 200, description: 'Season end processed successfully' })
  async processSeasonEnd(@Param('seasonId') seasonId: string) {
    return this.promotionRelegationService.processSeasonEnd(seasonId);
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
    return this.promotionRelegationService.getPromotionHistory(user.id, seasonId);
  }

  @Get('history/all')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get all promotion/relegation history (Admin only)' })
  @ApiResponse({ status: 200, description: 'History retrieved successfully' })
  async getAllPromotionHistory(@Query('userId') userId?: string, @Query('seasonId') seasonId?: string) {
    return this.promotionRelegationService.getPromotionHistory(userId, seasonId);
  }
}

