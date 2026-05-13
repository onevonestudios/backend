import { Body, Controller, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { response } from '../common/utils/response.util';
import { MatchRoomFeedbackService } from './match-room-feedback.service';
import { SubmitMatchRoomFeedbackDto } from './dto/submit-match-room-feedback.dto';

@ApiTags('Match Room Feedback')
@Controller('match-room-feedback')
@ApiBearerAuth('JWT-auth')
export class MatchRoomFeedbackController {
  constructor(private readonly matchRoomFeedbackService: MatchRoomFeedbackService) {}

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Submit optional post-proof match room feedback (pilot)' })
  async submit(
    @CurrentUser() user: { id: string },
    @Body() body: SubmitMatchRoomFeedbackDto,
  ) {
    const result = await this.matchRoomFeedbackService.submit(user.id, body);
    return response(result, 'Feedback saved');
  }
}
