import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { ReputationService } from './reputation.service';
import { response } from '../common/utils/response.util';

@ApiTags('Reputation')
@Controller('reputation')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class ReputationController {
  constructor(private readonly reputationService: ReputationService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get current user reputation with tier info' })
  async getMyReputation(@CurrentUser() user: { id: string }) {
    const rep = await this.reputationService.getOrCreateReputation(user.id);
    const tier = this.reputationService.getReputationTier(rep.reputationScore);
    return response({ ...rep, ...tier }, 'Reputation retrieved');
  }

  @Get('me/history')
  @ApiOperation({ summary: 'Get reputation history for current user' })
  async getMyHistory(
    @CurrentUser() user: { id: string },
    @Query('limit') limit?: string,
  ) {
    const data = await this.reputationService.getReputationHistory(
      user.id,
      limit ? parseInt(limit, 10) : 20,
    );
    return response(
      data ?? { history: [] },
      'History retrieved',
    );
  }

  @Get(':userId')
  @ApiOperation({ summary: 'Get reputation for a specific user (public info)' })
  async getUserReputation(@Param('userId') userId: string) {
    const rep = await this.reputationService.getOrCreateReputation(userId);
    const tier = this.reputationService.getReputationTier(rep.reputationScore);
    return response(
      {
        reputationScore: rep.reputationScore,
        verifiedMatchesCount: rep.verifiedMatchesCount,
        tier: tier.tier,
      },
      'Reputation retrieved',
    );
  }
}
