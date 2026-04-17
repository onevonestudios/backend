import {
  BadRequestException,
  Controller,
  Get,
  Patch,
  Post,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole, ReviewDecision } from '@prisma/client';
import { MatchReviewService } from './match-review.service';
import { UpdateStreamVodKickoffDto } from './dto/update-stream-vod-kickoff.dto';
import { ReanalyzeVodDto } from './dto/reanalyze-vod.dto';
import { ConfigService } from '../config/config.service';
import { response } from '../common/utils/response.util';

@ApiTags('Match Reviews (Admin)')
@Controller('admin/match-reviews')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('JWT-auth')
export class MatchReviewController {
  constructor(
    private readonly matchReviewService: MatchReviewService,
    private readonly configService: ConfigService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Get the admin match review queue' })
  async getReviewQueue(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('decision') decision?: ReviewDecision,
    @Query('sortBy') sortBy?: string,
  ) {
    const result = await this.matchReviewService.getReviewQueue({
      page: page ? parseInt(page, 10) : 1,
      limit: limit ? parseInt(limit, 10) : 20,
      decision,
      sortBy,
    });
    return response(result, 'Review queue');
  }

  @Get('pending-count')
  @ApiOperation({ summary: 'Get count of pending reviews' })
  async getPendingCount() {
    const count = await this.matchReviewService.getPendingReviewCount();
    return response({ count }, 'Pending count');
  }

  @Get('pipeline-config')
  @ApiOperation({
    summary: 'Risk/VOD pipeline flags for admin UI (no secrets)',
  })
  async getPipelineConfig() {
    return response(
      { vodAnalysisEnabled: this.configService.get('VOD_ANALYSIS_ENABLED') },
      'Pipeline config',
    );
  }

  @Get(':matchRoomId')
  @ApiOperation({ summary: 'Get detailed review for a match room' })
  async getReviewDetail(@Param('matchRoomId') matchRoomId: string) {
    const detail = await this.matchReviewService.getReviewDetail(matchRoomId);
    return response(detail, 'Review detail');
  }

  @Post(':matchRoomId/refresh-replay-links')
  @ApiOperation({
    summary: 'Re-sync Twitch VOD metadata and refresh resolved replay URLs (admin)',
  })
  async refreshReplayLinks(@Param('matchRoomId') matchRoomId: string) {
    const links = await this.matchReviewService.refreshReplayLinksForAdmin(matchRoomId);
    return response(links, 'Replay links refreshed');
  }

  @Post(':matchRoomId/reanalyze-vod')
  @ApiOperation({
    summary:
      'Re-enqueue VOD content analysis (verification OCR, score timeline) for this match room',
  })
  async reanalyzeVod(
    @Param('matchRoomId') matchRoomId: string,
    @Body() body: ReanalyzeVodDto,
  ) {
    const result = await this.matchReviewService.enqueueVodReanalysisForAdmin(
      matchRoomId,
      body,
    );
    return response(result, 'VOD reanalysis');
  }

  @Patch(':matchRoomId/streams/:streamId/vod-kickoff-offset')
  @ApiOperation({
    summary:
      'Set or clear per-stream VOD kickoff offset override (seconds from VOD start to match kickoff)',
  })
  async updateStreamVodKickoffOffset(
    @Param('matchRoomId') matchRoomId: string,
    @Param('streamId') streamId: string,
    @Body() body: UpdateStreamVodKickoffDto,
  ) {
    if (!Object.prototype.hasOwnProperty.call(body, 'vodKickoffOffsetOverrideSec')) {
      throw new BadRequestException(
        'vodKickoffOffsetOverrideSec is required (number or null to clear)',
      );
    }
    const result = await this.matchReviewService.updateStreamVodKickoffOffsetForAdmin(
      matchRoomId,
      streamId,
      body.vodKickoffOffsetOverrideSec ?? null,
    );
    return response(result, 'VOD kickoff offset updated');
  }

  @Post(':matchRoomId/reassess-risk')
  @ApiOperation({
    summary: 'Re-run risk scoring for this room (e.g. after VOD analysis completes)',
  })
  async reassessRisk(@Param('matchRoomId') matchRoomId: string) {
    const result = await this.matchReviewService.reassessRisk(matchRoomId);
    return response(result, 'Risk reassessed');
  }

  @Patch(':matchRoomId/decide')
  @ApiOperation({ summary: 'Make a review decision (approve, reject, request info, escalate)' })
  async makeDecision(
    @CurrentUser() user: { id: string },
    @Param('matchRoomId') matchRoomId: string,
    @Body('decision') decision: ReviewDecision,
    @Body('notes') notes?: string,
    @Body('player1Score') player1Score?: number,
    @Body('player2Score') player2Score?: number,
  ) {
    const validDecisions: ReviewDecision[] = [
      ReviewDecision.APPROVED,
      ReviewDecision.REJECTED,
      ReviewDecision.ESCALATED,
      ReviewDecision.INFO_REQUESTED,
    ];
    if (!validDecisions.includes(decision)) {
      throw new Error(`Invalid decision. Must be one of: ${validDecisions.join(', ')}`);
    }

    const result = await this.matchReviewService.makeDecision(
      matchRoomId,
      user.id,
      decision,
      notes,
      player1Score != null ? Number(player1Score) : undefined,
      player2Score != null ? Number(player2Score) : undefined,
    );
    return response(result, 'Decision recorded');
  }
}
