import { Controller, Get, Post, Param, Query, UseGuards, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { StatisticsService } from './statistics.service';
import { StatisticsRecalculationService } from './statistics-recalculation.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { UserRole } from '@prisma/client';
import { response } from '../common/utils/response.util';

@ApiTags('Statistics')
@Controller('statistics')
export class StatisticsController {
  constructor(
    private readonly statisticsService: StatisticsService,
    private readonly recalculationService: StatisticsRecalculationService,
  ) {}

  @Post('admin/seasons/:seasonId/recalculate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_ANALYTICS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Recalculate statistics for a season (Admin only)' })
  @ApiResponse({ status: 200, description: 'Statistics recalculated successfully' })
  async recalculateSeasonStatistics(@Param('seasonId') seasonId: string) {
    await this.recalculationService.recalculateSeasonStatistics(seasonId);
    return response({ seasonId }, 'Season statistics recalculated successfully');
  }

  @Post('admin/leagues/:leagueId/recalculate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Recalculate statistics for a league (Admin only)' })
  @ApiResponse({ status: 200, description: 'Statistics recalculated successfully' })
  async recalculateLeagueStatistics(@Param('leagueId') leagueId: string) {
    await this.recalculationService.recalculateLeagueStatistics(leagueId);
    return response({ leagueId }, 'League statistics recalculated successfully');
  }

  @Post('admin/matches/:matchId/recalculate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_ANALYTICS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Recalculate statistics for a match (Admin only)' })
  @ApiResponse({ status: 200, description: 'Statistics recalculated successfully' })
  async recalculateMatchStatistics(@Param('matchId') matchId: string) {
    await this.recalculationService.recalculateMatchStatistics(matchId);
    return response({ matchId }, 'Match statistics recalculated successfully');
  }

  @Get('leagues/:leagueId/standings')
  @Public()
  @SkipThrottle()
  @ApiOperation({ summary: 'Get league standings' })
  @ApiResponse({ status: 200, description: 'Standings retrieved successfully' })
  async getLeagueStandings(
    @Param('leagueId') leagueId: string,
    @Query('seasonId') seasonId?: string,
  ) {
    return this.statisticsService.getLeagueStandings(leagueId, seasonId);
  }

  @Get('players/me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get my player statistics' })
  @ApiResponse({ status: 200, description: 'Statistics retrieved successfully' })
  async getMyStatistics(
    @CurrentUser() user: any,
    @Query('leagueId') leagueId?: string,
    @Query('seasonId') seasonId?: string,
  ) {
    return this.statisticsService.getPlayerStatistics(user.id, leagueId, seasonId);
  }

  @Get('players/me/combined')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get my combined statistics (league + Champions League)' })
  @ApiResponse({ status: 200, description: 'Combined stats retrieved successfully' })
  async getMyCombinedStatistics(@CurrentUser() user: any) {
    return this.statisticsService.getMyCombinedStatistics(user.id);
  }

  @Get('players/me/career')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get my career totals (CL/leagues played and won, etc.)' })
  @ApiResponse({ status: 200, description: 'Career totals retrieved successfully' })
  async getMyCareerTotals(@CurrentUser() user: any) {
    return this.statisticsService.getCareerTotals(user.id);
  }

  @Get('players/:userId/combined')
  @Public()
  @SkipThrottle()
  @ApiOperation({ summary: 'Get public combined player statistics (league + Champions League)' })
  @ApiResponse({ status: 200, description: 'Combined stats retrieved successfully' })
  async getPlayerCombinedStatistics(@Param('userId') userId: string) {
    return this.statisticsService.getMyCombinedStatistics(userId);
  }

  @Get('players/:userId')
  @Public()
  @SkipThrottle()
  @ApiOperation({ summary: 'Get player statistics by user ID' })
  @ApiResponse({ status: 200, description: 'Statistics retrieved successfully' })
  async getPlayerStatistics(
    @Param('userId') userId: string,
    @Query('leagueId') leagueId?: string,
    @Query('seasonId') seasonId?: string,
  ) {
    return this.statisticsService.getPlayerStatistics(userId, leagueId, seasonId);
  }

  @Get('players/me/history')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get my match history' })
  @ApiResponse({ status: 200, description: 'Match history retrieved successfully' })
  async getMyMatchHistory(
    @CurrentUser() user: any,
    @Query('limit') limit?: string,
  ) {
    return this.statisticsService.getMatchHistory(user.id, limit ? parseInt(limit, 10) : 20);
  }

  @Get('players/:userId/history')
  @Public()
  @SkipThrottle()
  @ApiOperation({ summary: 'Get player match history' })
  @ApiResponse({ status: 200, description: 'Match history retrieved successfully' })
  async getPlayerMatchHistory(
    @Param('userId') userId: string,
    @Query('limit') limit?: string,
  ) {
    return this.statisticsService.getMatchHistory(userId, limit ? parseInt(limit, 10) : 20);
  }

  @Get('head-to-head/:opponentId')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get head-to-head record with opponent' })
  @ApiResponse({ status: 200, description: 'Head-to-head record retrieved successfully' })
  async getHeadToHead(@CurrentUser() user: any, @Param('opponentId') opponentId: string) {
    return this.statisticsService.getHeadToHead(user.id, opponentId);
  }

  @Get('head-to-head/public/:player1Id/:player2Id/full')
  @Public()
  @SkipThrottle()
  @ApiOperation({
    summary:
      'Public head-to-head overview (per-player summaries, mutual meetings, recent vs others)',
  })
  @ApiResponse({ status: 200, description: 'Public head-to-head overview retrieved successfully' })
  async getPublicHeadToHeadFull(
    @Param('player1Id') player1Id: string,
    @Param('player2Id') player2Id: string,
  ) {
    return this.statisticsService.getPublicHeadToHeadFull(player1Id, player2Id);
  }

  @Get('head-to-head/public/:player1Id/:player2Id')
  @Public()
  @SkipThrottle()
  @ApiOperation({ summary: 'Get public head-to-head record between two players' })
  @ApiResponse({ status: 200, description: 'Public head-to-head record retrieved successfully' })
  async getPublicHeadToHead(
    @Param('player1Id') player1Id: string,
    @Param('player2Id') player2Id: string,
  ) {
    return this.statisticsService.getPublicHeadToHead(player1Id, player2Id);
  }

  @Get('seasons/:seasonId')
  @ApiOperation({ summary: 'Get season statistics' })
  @ApiResponse({ status: 200, description: 'Season statistics retrieved successfully' })
  async getSeasonStatistics(@Param('seasonId') seasonId: string) {
    return this.statisticsService.getSeasonStatistics(seasonId);
  }
}

