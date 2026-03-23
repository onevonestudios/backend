import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { AchievementsService } from './achievements.service';

@ApiTags('Achievements')
@Controller('achievements')
export class AchievementsController {
  constructor(private readonly achievementsService: AchievementsService) {}

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get my achievements' })
  @ApiResponse({ status: 200, description: 'Achievements retrieved successfully' })
  async getMyAchievements(
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.achievementsService.getAchievementsForUser(user.id);
    return response(data, 'Achievements retrieved successfully');
  }

  @Public()
  @Get('users/:userId')
  @ApiOperation({ summary: 'Get public achievements for a user' })
  @ApiResponse({ status: 200, description: 'Achievements retrieved successfully' })
  async getUserAchievements(
    @Param('userId') userId: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.achievementsService.getAchievementsForUser(userId);
    return response(data, 'Achievements retrieved successfully');
  }

  @Public()
  @Get('badges')
  @ApiOperation({ summary: 'Get badge summaries for multiple users' })
  @ApiResponse({ status: 200, description: 'Badges retrieved successfully' })
  async getBadges(
    @Query('ids') ids?: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const userIds = ids
      ? ids
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean)
      : [];
    const data = await this.achievementsService.getBadgeSummaryForUsers(userIds);
    return response(data, 'Badges retrieved successfully');
  }
}
