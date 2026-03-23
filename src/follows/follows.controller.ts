import {
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { FollowsService } from './follows.service';

@ApiTags('Follows')
@Controller('follows')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class FollowsController {
  constructor(private readonly followsService: FollowsService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get the current user follow lists' })
  @ApiResponse({ status: 200, description: 'Follow lists retrieved successfully' })
  async getMyFollowing(
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.followsService.getMyFollowing(user.id);
    return response(data, 'Follow lists retrieved successfully');
  }

  @Post('players/:userId')
  @ApiOperation({ summary: 'Follow a player' })
  @ApiResponse({ status: 201, description: 'Player followed successfully' })
  async followPlayer(
    @CurrentUser() user: { id: string },
    @Param('userId') followedUserId: string,
  ): Promise<ApiResponseInterface<{ following: boolean }>> {
    const data = await this.followsService.followPlayer(user.id, followedUserId);
    return response(data, 'Player followed successfully');
  }

  @Delete('players/:userId')
  @ApiOperation({ summary: 'Unfollow a player' })
  @ApiResponse({ status: 200, description: 'Player unfollowed successfully' })
  async unfollowPlayer(
    @CurrentUser() user: { id: string },
    @Param('userId') followedUserId: string,
  ): Promise<ApiResponseInterface<{ following: boolean }>> {
    const data = await this.followsService.unfollowPlayer(user.id, followedUserId);
    return response(data, 'Player unfollowed successfully');
  }

  @Post('leagues/:leagueId')
  @ApiOperation({ summary: 'Follow a league' })
  @ApiResponse({ status: 201, description: 'League followed successfully' })
  async followLeague(
    @CurrentUser() user: { id: string },
    @Param('leagueId') leagueId: string,
  ): Promise<ApiResponseInterface<{ following: boolean }>> {
    const data = await this.followsService.followLeague(user.id, leagueId);
    return response(data, 'League followed successfully');
  }

  @Delete('leagues/:leagueId')
  @ApiOperation({ summary: 'Unfollow a league' })
  @ApiResponse({ status: 200, description: 'League unfollowed successfully' })
  async unfollowLeague(
    @CurrentUser() user: { id: string },
    @Param('leagueId') leagueId: string,
  ): Promise<ApiResponseInterface<{ following: boolean }>> {
    const data = await this.followsService.unfollowLeague(user.id, leagueId);
    return response(data, 'League unfollowed successfully');
  }
}
