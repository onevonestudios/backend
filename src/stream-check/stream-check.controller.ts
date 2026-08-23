import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { StreamCheckService } from './stream-check.service';
import { response } from '../common/utils/response.util';

@ApiTags('Stream Check')
@Controller('users/me')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class StreamCheckController {
  constructor(private readonly streamCheckService: StreamCheckService) {}

  @Get('stream-check')
  @ApiOperation({
    summary:
      'Check the current user’s streaming setup (Twitch live + VOD presence, YouTube linked).',
    description:
      'Returns a snapshot the profile UI uses to render a pre-match readiness checklist outside of an actual match — players can verify their setup before a fixture so they do not lose a match to a misconfigured stream.',
  })
  async checkSelf(@CurrentUser() user: { id: string }) {
    const result = await this.streamCheckService.checkForUser(user.id);
    return response(result, 'Stream setup snapshot');
  }
}
