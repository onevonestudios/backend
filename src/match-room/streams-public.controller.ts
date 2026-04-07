import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { response } from '../common/utils/response.util';
import { PublicStreamsService } from './public-streams.service';

@ApiTags('Streams (public)')
@Controller('streams')
export class StreamsPublicController {
  constructor(private readonly publicStreams: PublicStreamsService) {}

  @Public()
  @Get('live')
  @ApiOperation({
    summary:
      'List competitive matches with live Twitch/YouTube gameplay right now (probed in real time)',
  })
  async listLive() {
    const data = await this.publicStreams.listLiveMatchStreams();
    return response(data, 'Live match streams');
  }

  @Public()
  @Get('vod')
  @ApiOperation({
    summary: 'List recorded match streams (VOD) from verified room streams',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async listVod(@Query('limit') limitRaw?: string) {
    const parsed = limitRaw != null ? parseInt(limitRaw, 10) : 40;
    const limit = Number.isFinite(parsed) ? parsed : 40;
    const data = await this.publicStreams.listVodStreams(limit);
    return response(data, 'Match stream VODs');
  }
}
