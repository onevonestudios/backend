import { Controller, Get, Query, UseGuards } from '@nestjs/common';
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
import { FeedService } from './feed.service';

@ApiTags('Feed')
@Controller('feed')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class FeedController {
  constructor(private readonly feedService: FeedService) {}

  @Get()
  @ApiOperation({ summary: 'Get a personalized activity feed' })
  @ApiResponse({ status: 200, description: 'Feed retrieved successfully' })
  async getFeed(
    @CurrentUser() user: { id: string },
    @Query('limit') limit?: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.feedService.getFeed(
      user.id,
      limit ? parseInt(limit, 10) : 25,
    );
    return response(data, 'Feed retrieved successfully');
  }
}
