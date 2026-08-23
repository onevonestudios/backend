import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Param,
  Body,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiConsumes, ApiBody } from '@nestjs/swagger';
import { MatchesService } from './matches.service';
import { MatchRoomService } from '../match-room/match-room.service';
import { MatchRoomChatService } from '../match-room-chat/match-room-chat.service';
import {
  SendChatImageDto,
  SendChatMessageDto,
} from '../match-room-chat/dto/send-chat-message.dto';
import { BadRequestException } from '@nestjs/common';
import { ListChatMessagesDto } from '../match-room-chat/dto/list-chat-messages.dto';
import { SubmitResultDto } from './dto/submit-result.dto';
import { FileDisputeDto } from './dto/file-dispute.dto';
import { resolveDisputeSchema } from './dto/resolve-dispute.dto';
import type { ResolveDisputeDtoType } from './dto/resolve-dispute.dto';
import { createRescheduleRequestSchema } from './dto/create-reschedule-request.dto';
import type { CreateRescheduleRequestDto } from './dto/create-reschedule-request.dto';
import { respondRescheduleSchema } from './dto/respond-reschedule.dto';
import type { RespondRescheduleDto } from './dto/respond-reschedule.dto';
import { setAvailabilitySchema } from './dto/set-availability.dto';
import type { SetAvailabilityDto } from './dto/set-availability.dto';
import { MatchAvailabilityService } from './match-availability.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole } from '@prisma/client';
import { SkipThrottle } from '@nestjs/throttler';
import { response } from '../common/utils/response.util';

@ApiTags('Matches')
@Controller('matches')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class MatchesController {
  constructor(
    private readonly matchesService: MatchesService,
    private readonly matchRoomService: MatchRoomService,
    private readonly matchRoomChatService: MatchRoomChatService,
    private readonly matchAvailabilityService: MatchAvailabilityService,
  ) {}

  @Post('submit-result')
  @SkipThrottle()
  @UseInterceptors(FileInterceptor('screenshot'))
  @ApiOperation({ summary: 'Submit match result' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        matchId: { type: 'string' },
        player1Score: { type: 'number' },
        player2Score: { type: 'number' },
        screenshot: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Result submitted successfully' })
  async submitResult(
    @CurrentUser() user: any,
    @Body() submitResultDto: SubmitResultDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.matchesService.submitResult(user.id, submitResultDto, file);
  }

  @Put('results/:id/confirm')
  @SkipThrottle()
  @ApiOperation({ summary: 'Confirm match result' })
  @ApiResponse({ status: 200, description: 'Result confirmed successfully' })
  async confirmResult(@Param('id') id: string, @CurrentUser() user: any) {
    return this.matchesService.confirmResult(id, user.id);
  }

  @Post('disputes')
  @UseInterceptors(FileInterceptor('evidence'))
  @ApiOperation({ summary: 'File a dispute for a match result' })
  @ApiConsumes('multipart/form-data')
  @ApiResponse({ status: 201, description: 'Dispute filed successfully' })
  async fileDispute(
    @CurrentUser() user: any,
    @Body() fileDisputeDto: FileDisputeDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.matchesService.fileDispute(user.id, fileDisputeDto, file);
  }

  @Get('disputes')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.RESOLVE_DISPUTES)
  @ApiOperation({ summary: 'List disputes (Admin only)' })
  @ApiResponse({ status: 200, description: 'Disputes retrieved successfully' })
  async getDisputes(@Query('status') status?: string) {
    const data = await this.matchesService.getDisputes(
      status as 'PENDING' | 'RESOLVED' | 'DISMISSED' | undefined,
    );
    return response(data, 'Disputes retrieved successfully');
  }

  @Patch('disputes/:id/resolve')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.RESOLVE_DISPUTES)
  @UseInterceptors(FileInterceptor('evidence'))
  @ApiOperation({ summary: 'Resolve or dismiss a dispute (Admin only)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['RESOLVED', 'DISMISSED'] },
        player1Score: { type: 'number' },
        player2Score: { type: 'number' },
        resolutionNotes: { type: 'string' },
        evidence: {
          type: 'string',
          format: 'binary',
        },
      },
      required: ['status'],
    },
  })
  @ApiResponse({ status: 200, description: 'Dispute resolved successfully' })
  async resolveDispute(
    @Param('id') id: string,
    @CurrentUser() user: any,
    @Body() body: unknown,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const dto = resolveDisputeSchema.parse(body) as ResolveDisputeDtoType;
    const data = await this.matchesService.resolveDispute(id, user.id, dto, file);
    return response(data, 'Dispute resolved successfully');
  }

  @Get('me/pending-actions')
  @ApiOperation({ summary: 'Get my pending match actions (submit result / confirm result)' })
  @ApiResponse({ status: 200, description: 'Pending actions retrieved successfully' })
  async getMyPendingMatchActions(@CurrentUser() user: any) {
    const data = await this.matchesService.getMyPendingMatchActions(user.id);
    return response(data, 'Pending match actions retrieved successfully');
  }

  @Get('me')
  @ApiOperation({ summary: 'Get my matches' })
  @ApiResponse({ status: 200, description: 'Matches retrieved successfully' })
  async getMyMatches(@CurrentUser() user: any) {
    return this.matchesService.getMyMatches(user.id);
  }

  @Get('admin/live')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_LIVE_MATCHES)
  @ApiOperation({ summary: 'Get live matches (Admin only)' })
  @ApiResponse({ status: 200, description: 'Live matches retrieved successfully' })
  async getLiveMatches() {
    const data = await this.matchesService.getLiveMatches();
    return response(data, 'Live matches retrieved successfully');
  }

  @Get('admin/:matchId/room-forfeit')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_MATCH_REVIEWS)
  @ApiOperation({ summary: 'Get match room forfeit details (Admin only)' })
  @ApiResponse({ status: 200, description: 'Forfeit detail retrieved' })
  async getRoomForfeitDetail(@Param('matchId') matchId: string) {
    const data = await this.matchRoomService.getRoomForfeitDetail(matchId);
    return response(data, 'Forfeit detail retrieved');
  }

  @Get('admin/:matchId/tracking')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_MATCH_REVIEWS)
  @ApiOperation({ summary: 'Admin fixture + match room tracking summary' })
  @ApiResponse({ status: 200, description: 'Tracking detail retrieved' })
  async getAdminMatchTracking(@Param('matchId') matchId: string) {
    const data = await this.matchRoomService.getAdminMatchTrackingDetail(matchId);
    return response(data, 'Match tracking retrieved');
  }

  @Get('me/chat-unread-counts')
  @ApiOperation({
    summary: "Get the current user's unread chat counts grouped by matchId (for fixture-card badges)",
  })
  @ApiResponse({ status: 200, description: 'Unread chat counts retrieved successfully' })
  async getMyChatUnreadCounts(@CurrentUser() user: any) {
    const counts = await this.matchRoomChatService.getUnreadChatCountsForUser(user.id);
    return response({ counts }, 'Unread chat counts');
  }

  @Get(':matchId/chat')
  @ApiOperation({ summary: 'List private chat messages for a fixture (players + admins only)' })
  @ApiResponse({ status: 200, description: 'Chat messages retrieved successfully' })
  async listMatchChatMessages(
    @Param('matchId') matchId: string,
    @CurrentUser() user: any,
    @Query() query: ListChatMessagesDto,
  ) {
    const data = await this.matchRoomChatService.listMessagesByMatch(
      matchId,
      { id: user.id, role: user.role },
      { limit: query.limit, before: query.before },
    );
    return response(data, 'Chat messages');
  }

  @Post(':matchId/chat')
  @ApiOperation({ summary: 'Send a private chat message for a fixture (players + admins only)' })
  @ApiResponse({ status: 201, description: 'Chat message sent successfully' })
  async sendMatchChatMessage(
    @Param('matchId') matchId: string,
    @CurrentUser() user: any,
    @Body() dto: SendChatMessageDto,
  ) {
    const data = await this.matchRoomChatService.sendMessageByMatch(
      matchId,
      { id: user.id, role: user.role },
      dto.text,
    );
    return response(data, 'Message sent');
  }

  @Post(':matchId/chat/read')
  @ApiOperation({
    summary: 'Mark all messages from other senders in this match chat as read by the current user',
  })
  @ApiResponse({ status: 200, description: 'Chat marked as read' })
  async markMatchChatRead(
    @Param('matchId') matchId: string,
    @CurrentUser() user: any,
  ) {
    const data = await this.matchRoomChatService.markChatReadByMatch(matchId, {
      id: user.id,
      role: user.role,
    });
    return response(data, 'Chat marked as read');
  }

  @Post(':matchId/chat/image')
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Send an image attachment in this fixture chat (with an optional caption)',
  })
  @ApiResponse({ status: 201, description: 'Image sent successfully' })
  async sendMatchChatImage(
    @Param('matchId') matchId: string,
    @CurrentUser() user: any,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: SendChatImageDto,
  ) {
    if (!file) {
      throw new BadRequestException('An image file is required');
    }
    const data = await this.matchRoomChatService.sendImageMessageByMatch(
      matchId,
      { id: user.id, role: user.role },
      file,
      dto.text,
    );
    return response(data, 'Image sent');
  }

  @Get('leagues/:leagueId')
  @ApiOperation({ summary: 'Get all matches for a league' })
  @ApiResponse({ status: 200, description: 'Matches retrieved successfully' })
  async getLeagueMatches(@Param('leagueId') leagueId: string) {
    return this.matchesService.getLeagueMatches(leagueId);
  }

  @Post(':matchId/reschedule-request')
  @ApiOperation({ summary: 'Request to reschedule a match (24h before kick-off, mutual approval)' })
  @ApiResponse({ status: 201, description: 'Reschedule request created' })
  @ApiResponse({ status: 400, description: 'Invalid request or too close to kick-off' })
  async createRescheduleRequest(
    @Param('matchId') matchId: string,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const dto = createRescheduleRequestSchema.parse(body) as CreateRescheduleRequestDto;
    const data = await this.matchesService.createRescheduleRequest(matchId, user.id, dto);
    return response(data, 'Reschedule request created');
  }

  @Get(':matchId/reschedule-request')
  @ApiOperation({ summary: 'Get pending reschedule request for a match' })
  @ApiResponse({ status: 200, description: 'Pending request or null' })
  async getRescheduleRequest(
    @Param('matchId') matchId: string,
    @CurrentUser() user: any,
  ) {
    const data = await this.matchesService.getRescheduleRequestForMatch(matchId, user.id);
    return response(data, 'Reschedule request retrieved');
  }

  @Patch('reschedule-requests/:requestId/respond')
  @ApiOperation({ summary: 'Approve or reject a reschedule request (opponent only)' })
  @ApiResponse({ status: 200, description: 'Response recorded' })
  async respondToRescheduleRequest(
    @Param('requestId') requestId: string,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const dto = respondRescheduleSchema.parse(body) as RespondRescheduleDto;
    const data = await this.matchesService.respondToRescheduleRequest(requestId, user.id, dto);
    return response(data, 'Reschedule response recorded');
  }

  @Put(':matchId/availability')
  @ApiOperation({
    summary:
      'Self-report availability for an upcoming match (AVAILABLE / RUNNING_LATE / TENTATIVE / UNAVAILABLE).',
    description:
      'Idempotent — players can change their state right up to kickoff. Opponent gets an in-app notification only when the status is not AVAILABLE (avoids inbox spam for the happy path).',
  })
  @ApiResponse({ status: 200, description: 'Availability recorded' })
  async setAvailability(
    @Param('matchId') matchId: string,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const dto = setAvailabilitySchema.parse(body) as SetAvailabilityDto;
    const data = await this.matchAvailabilityService.setConfirmation({
      matchId,
      userId: user.id,
      status: dto.status,
      note: dto.note ?? null,
    });
    return response(data, 'Availability recorded');
  }

  @Get(':matchId/availability')
  @ApiOperation({
    summary: 'Get both players’ availability confirmations for a match.',
  })
  async getAvailability(@Param('matchId') matchId: string) {
    const data = await this.matchAvailabilityService.getForMatch(matchId);
    return response(data, 'Availability retrieved');
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get match by ID' })
  @ApiResponse({ status: 200, description: 'Match retrieved successfully' })
  async getMatchById(@Param('id') id: string) {
    return this.matchesService.getMatchById(id);
  }
}

