import {
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { response } from '../common/utils/response.util';
import type { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { VodAnalysisQueueService } from '../match-proof/vod-analysis-queue.service';
import { MatchRoomService } from '../match-room/match-room.service';
import { MatchReviewService } from '../match-review/match-review.service';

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
  @ApiQuery({ name: 'q', required: false, description: 'Search text (min 2 chars for name search)' })
  @ApiQuery({ name: 'page', required: false, description: 'Page (1-based); used for player name search' })
  @ApiQuery({ name: 'limit', required: false, description: 'Page size (1–50, default 20)' })
  async search(
    @Query('q') q?: string,
    @Query('page') pageStr?: string,
    @Query('limit') limitStr?: string,
  ) {
    const page = pageStr ? Math.max(1, parseInt(pageStr, 10) || 1) : 1;
    const limit = limitStr ? Math.min(50, Math.max(1, parseInt(limitStr, 10) || 20)) : 20;
    const result = await this.matchRoomService.adminSearchMatchRooms(q ?? '', { page, limit });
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
