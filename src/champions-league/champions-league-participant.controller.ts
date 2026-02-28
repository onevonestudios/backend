import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { ChampionsLeagueService } from './champions-league.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { response } from '../common/utils/response.util';
import type { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@ApiTags('Champions League')
@Controller('champions-league/participant')
export class ChampionsLeagueParticipantController {
  constructor(private readonly championsLeagueService: ChampionsLeagueService) {}

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List Champions Leagues I am in (with my scheduled matches)' })
  @ApiResponse({ status: 200, description: 'My Champions League competitions' })
  async findMy(
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.championsLeagueService.findMyChampionsLeagues(user.id);
    return response(data, 'My Champions leagues retrieved');
  }
}
