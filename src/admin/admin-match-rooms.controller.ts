import {
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  MatchRoomStatus,
  MatchStatus,
  ReviewDecision,
  UserRole,
} from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { response } from '../common/utils/response.util';
import type { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { VodAnalysisQueueService } from '../match-proof/vod-analysis-queue.service';
import {
  MatchRoomService,
  type AdminMatchRoomSearchFilters,
} from '../match-room/match-room.service';
import { MatchReviewService } from '../match-review/match-review.service';

const MATCH_STATUSES = Object.values(MatchStatus);
const ROOM_STATUSES = Object.values(MatchRoomStatus);
const REVIEW_DECISIONS = Object.values(ReviewDecision);

function parseAdminMatchRoomSearchFilters(
  hasStream?: string,
  matchEnded?: string,
  matchStatusStr?: string,
  roomStatusStr?: string,
  reviewDecisionStr?: string,
): AdminMatchRoomSearchFilters | undefined {
  const filters: AdminMatchRoomSearchFilters = {};
  if (hasStream === '1' || hasStream === 'true') {
    filters.hasStream = true;
  }
  if (matchEnded === '1' || matchEnded === 'true') {
    filters.matchEnded = true;
  }
  if (matchStatusStr && MATCH_STATUSES.includes(matchStatusStr as MatchStatus)) {
    filters.matchStatus = matchStatusStr as MatchStatus;
  }
  if (roomStatusStr && ROOM_STATUSES.includes(roomStatusStr as MatchRoomStatus)) {
    filters.roomStatus = roomStatusStr as MatchRoomStatus;
  }
  if (reviewDecisionStr === 'NONE') {
    filters.reviewDecision = 'NONE';
  } else if (
    reviewDecisionStr &&
    REVIEW_DECISIONS.includes(reviewDecisionStr as ReviewDecision)
  ) {
    filters.reviewDecision = reviewDecisionStr as ReviewDecision;
  }
  if (
    !filters.hasStream &&
    !filters.matchEnded &&
    !filters.matchStatus &&
    !filters.roomStatus &&
    !filters.reviewDecision
  ) {
    return undefined;
  }
  return filters;
}

@ApiTags('Admin')
@Controller('admin/match-rooms')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('JWT-auth')
export class AdminMatchRoomsController {
  constructor(
    private readonly vodAnalysisQueue: VodAnalysisQueueService,
    private readonly matchRoomService: MatchRoomService,
    private readonly matchReviewService: MatchReviewService,
  ) {}

  @Get('search')
  @ApiOperation({
    summary:
      'Search match rooms by CUID (room or match id), 6-char room/verification code, or player display name',
  })
  @ApiQuery({ name: 'q', required: false, description: 'Search text (min 2 chars for name search; optional if filters set)' })
  @ApiQuery({ name: 'page', required: false, description: 'Page (1-based); used for player name search' })
  @ApiQuery({ name: 'limit', required: false, description: 'Page size (1–50, default 20)' })
  @ApiQuery({ name: 'hasStream', required: false, description: 'true: at least one stream activation or submitted stream row' })
  @ApiQuery({ name: 'matchEnded', required: false, description: 'true: room has matchEndedAt set' })
  @ApiQuery({ name: 'matchStatus', required: false, enum: MatchStatus })
  @ApiQuery({ name: 'roomStatus', required: false, enum: MatchRoomStatus })
  @ApiQuery({
    name: 'reviewDecision',
    required: false,
    description: 'MatchReview decision, or NONE for no review row',
  })
  async search(
    @Query('q') q?: string,
    @Query('page') pageStr?: string,
    @Query('limit') limitStr?: string,
    @Query('hasStream') hasStream?: string,
    @Query('matchEnded') matchEnded?: string,
    @Query('matchStatus') matchStatusStr?: string,
    @Query('roomStatus') roomStatusStr?: string,
    @Query('reviewDecision') reviewDecisionStr?: string,
  ) {
    const page = pageStr ? Math.max(1, parseInt(pageStr, 10) || 1) : 1;
    const limit = limitStr ? Math.min(50, Math.max(1, parseInt(limitStr, 10) || 20)) : 20;
    const filters = parseAdminMatchRoomSearchFilters(
      hasStream,
      matchEnded,
      matchStatusStr,
      roomStatusStr,
      reviewDecisionStr,
    );
    const result = await this.matchRoomService.adminSearchMatchRooms(
      q ?? '',
      { page, limit },
      filters,
    );
    return response(result, 'Match room search');
  }

  @Get(':matchRoomId/pipeline')
  @ApiOperation({
    summary:
      'Admin pipeline detail (proofs, streams, risk, VOD) with or without a match review row',
  })
  async pipeline(@Param('matchRoomId') matchRoomId: string) {
    const detail = await this.matchReviewService.getAdminMatchRoomPipeline(matchRoomId);
    return response(detail, 'Pipeline detail');
  }

  @Post(':matchRoomId/reanalyze-vod')
  @ApiOperation({
    summary: 'Re-enqueue VOD content analysis for a match room (verification OCR, score timeline)',
  })
  async reanalyzeVod(
    @Param('matchRoomId') matchRoomId: string,
  ): Promise<ApiResponseInterface<{ enqueued: boolean; message: string }>> {
    const r = await this.vodAnalysisQueue.enqueueForRoom(matchRoomId, {
      force: true,
    });
    if (!r.ok) {
      return response(
        { enqueued: false, message: r.reason ?? 'Enqueue failed' },
        'VOD analysis not enqueued',
      );
    }
    return response(
      {
        enqueued: true,
        message:
          'VOD analysis job queued (PENDING). Worker runs about every 30 seconds.',
      },
      'VOD analysis job enqueued',
    );
  }
}
