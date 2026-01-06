import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { StatisticsService } from './statistics.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@ApiTags('Statistics')
@Controller('statistics')
export class StatisticsController {
  constructor(private readonly statisticsService: StatisticsService) {}

  @Get('leagues/:leagueId/standings')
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

  @Get('players/:userId')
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

  @Get('seasons/:seasonId')
  @ApiOperation({ summary: 'Get season statistics' })
  @ApiResponse({ status: 200, description: 'Season statistics retrieved successfully' })
  async getSeasonStatistics(@Param('seasonId') seasonId: string) {
    return this.statisticsService.getSeasonStatistics(seasonId);
  }
}

