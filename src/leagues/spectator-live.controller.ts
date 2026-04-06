import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  DefaultValuePipe,
  ParseIntPipe,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { response } from '../common/utils/response.util';
import { SpectatorPollChoice } from '@prisma/client';
import { SpectatorLiveService } from './spectator-live.service';
import {
  PostSpectatorChatDto,
  PostSpectatorPollVoteDto,
} from './dto/spectator-live.dto';

@ApiTags('Leagues')
@Controller('leagues/scores/live')
export class SpectatorLiveController {
  constructor(private readonly spectatorLive: SpectatorLiveService) {}

  @SkipThrottle()
  @Public()
  @Get(':matchId/chat')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'List spectator chat messages (live and replay; read-only archive after the match)',
  })
  async listChat(
    @Param('matchId') matchId: string,
    @Query('limit', new DefaultValuePipe(50), ParseIntPipe) limit: number,
    @Query('before') before?: string,
  ) {
    const result = await this.spectatorLive.listChat(matchId, {
      limit,
      before,
    });
    return response(result, 'Chat messages retrieved');
  }

  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Public()
  @HttpCode(HttpStatus.OK)
  @Post(':matchId/chat')
  @ApiOperation({ summary: 'Post a spectator chat message' })
  async postChat(
    @Param('matchId') matchId: string,
    @Headers('x-spectator-id') spectatorHeader: string | undefined,
    @Body() body: PostSpectatorChatDto,
  ) {
    const spectatorId = this.spectatorLive.resolveSpectatorId(spectatorHeader);
    const result = await this.spectatorLive.postChat(matchId, spectatorId, body);
    return response(result, 'Message posted');
  }

  @SkipThrottle()
  @Public()
  @Get(':matchId/poll')
  @ApiOperation({ summary: 'Get win poll totals for a live match' })
  async getPoll(
    @Param('matchId') matchId: string,
    @Headers('x-spectator-id') spectatorHeader: string | undefined,
  ) {
    const spectatorId = spectatorHeader?.trim();
    const result = await this.spectatorLive.getPoll(
      matchId,
      spectatorId && spectatorId.length > 0 ? spectatorId : undefined,
    );
    return response(result, 'Poll retrieved');
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Public()
  @HttpCode(HttpStatus.OK)
  @Post(':matchId/poll/vote')
  @ApiOperation({ summary: 'Vote once in the win poll' })
  async postPollVote(
    @Param('matchId') matchId: string,
    @Headers('x-spectator-id') spectatorHeader: string | undefined,
    @Body() body: PostSpectatorPollVoteDto,
  ) {
    const spectatorId = this.spectatorLive.resolveSpectatorId(spectatorHeader);
    const choice =
      body.choice === 'PLAYER1'
        ? SpectatorPollChoice.PLAYER1
        : SpectatorPollChoice.PLAYER2;
    const result = await this.spectatorLive.postVote(matchId, spectatorId, choice);
    return response(result, 'Vote recorded');
  }

  @SkipThrottle()
  @Public()
  @HttpCode(HttpStatus.OK)
  @Post(':matchId/spectator')
  @ApiOperation({ summary: 'Issue or validate a spectator id (UUID v4)' })
  async postSpectator(
    @Param('matchId') matchId: string,
    @Headers('x-spectator-id') existingHeader: string | undefined,
  ) {
    await this.spectatorLive.assertSpectatorSessionAllowed(matchId);
    const result = this.spectatorLive.issueSpectatorId(existingHeader);
    return response(result, 'Spectator session ready');
  }

  @SkipThrottle()
  @Public()
  @Get(':matchId')
  @ApiOperation({ summary: 'Get public live watch context for a match' })
  async getLiveContext(@Param('matchId') matchId: string) {
    const result = await this.spectatorLive.getLiveContext(matchId);
    return response(result, 'Live context retrieved');
  }
}
