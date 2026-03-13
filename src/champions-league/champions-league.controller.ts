import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { ChampionsLeagueService } from './champions-league.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { UserRole, SkillTier } from '@prisma/client';
import { response } from '../common/utils/response.util';
import type { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { commenceChampionsLeagueSchema } from './dto/commence-champions-league.dto';
import { updateChampionsLeagueSchema } from './dto/update-champions-league.dto';
import { submitMatchResultSchema } from './dto/submit-match-result.dto';
import { updateMatchScheduledSchema } from './dto/update-match-scheduled.dto';
import { createRescheduleRequestSchema } from '../matches/dto/create-reschedule-request.dto';
import { respondRescheduleSchema } from '../matches/dto/respond-reschedule.dto';
import { ChampionsLeagueStatus } from '@prisma/client';
import { CurrentUser } from '../common/decorators/current-user.decorator';

@ApiTags('Champions League')
@Controller('champions-league')
export class ChampionsLeagueController {
  constructor(private readonly championsLeagueService: ChampionsLeagueService) {}

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get my Champions Leagues and upcoming matches' })
  @ApiResponse({ status: 200, description: 'List of my active Champions Leagues' })
  async getMyChampionsLeagues(@CurrentUser() user: { id: string }): Promise<ApiResponseInterface<unknown>> {
    const data = await this.championsLeagueService.getMyChampionsLeagues(user.id);
    return response(data, 'My Champions Leagues retrieved');
  }

  @Get('eligibility')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_CHAMPIONS_LEAGUE)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Preview qualified players for a season (Admin)',
    description:
      'Returns top 4 per division of the selected tier (default ELITE). Participant count may be 0–16. Use skillTier to choose ELITE, ADVANCED, INTERMEDIATE, or BEGINNER.',
  })
  @ApiResponse({ status: 200, description: 'Eligibility list' })
  async getEligibility(
    @Query('seasonId') seasonId: string,
    @Query('gameVersion') gameVersion?: string,
    @Query('skillTier') skillTier?: SkillTier,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.championsLeagueService.getEligibility(
      seasonId,
      gameVersion,
      skillTier ?? SkillTier.ELITE,
    );
    return response(data, 'Eligibility retrieved');
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_CHAMPIONS_LEAGUE)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Commence a new Champions League (Admin)',
    description:
      'Optional participantUserIds (2–16) to use a custom list (each must be registered in the source season). Optional skillTier (default ELITE) when using auto eligibility. Supported sizes: 2, 4, 8, 16.',
  })
  @ApiResponse({ status: 201, description: 'Champions League created with bracket' })
  async commence(
    @Body() body: unknown,
  ): Promise<ApiResponseInterface<unknown>> {
    const dto = commenceChampionsLeagueSchema.parse(body);
    const data = await this.championsLeagueService.commence(dto);
    return response(data, 'Champions League commenced');
  }

  @Get()
  @ApiOperation({ summary: 'List Champions League competitions' })
  @ApiResponse({ status: 200, description: 'List of competitions' })
  async findAll(
    @Query('status') status?: ChampionsLeagueStatus,
    @Query('sourceSeasonId') sourceSeasonId?: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const filters: { status?: ChampionsLeagueStatus; sourceSeasonId?: string } = {};
    if (status) filters.status = status;
    if (sourceSeasonId) filters.sourceSeasonId = sourceSeasonId;
    const data = await this.championsLeagueService.findAll(
      Object.keys(filters).length ? filters : undefined,
    );
    return response(data, 'Champions leagues retrieved');
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get Champions League by ID with bracket data' })
  @ApiResponse({ status: 200, description: 'Competition with participants and matches' })
  async findById(@Param('id') id: string): Promise<ApiResponseInterface<unknown>> {
    const data = await this.championsLeagueService.findById(id);
    return response(data, 'Champions league retrieved');
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_CHAMPIONS_LEAGUE)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Delete Champions League and all its participants/matches (Admin)' })
  @ApiResponse({ status: 200, description: 'Deleted' })
  async remove(@Param('id') id: string): Promise<ApiResponseInterface<unknown>> {
    const data = await this.championsLeagueService.remove(id);
    return response(data, 'Champions league deleted');
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_CHAMPIONS_LEAGUE)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Update Champions League (Admin)' })
  @ApiResponse({ status: 200, description: 'Updated' })
  async update(
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<ApiResponseInterface<unknown>> {
    const dto = updateChampionsLeagueSchema.parse(body);
    const data = await this.championsLeagueService.update(id, dto);
    return response(data, 'Champions league updated');
  }

  @Patch(':id/matches/:matchId')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_CHAMPIONS_LEAGUE)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Update match scheduled date (Admin)' })
  @ApiResponse({ status: 200, description: 'Match schedule updated' })
  async updateMatchScheduled(
    @Param('id') id: string,
    @Param('matchId') matchId: string,
    @Body() body: unknown,
  ): Promise<ApiResponseInterface<unknown>> {
    const dto = updateMatchScheduledSchema.parse(body);
    const data = await this.championsLeagueService.updateMatchScheduledDate(id, matchId, dto);
    return response(data, 'Match schedule updated');
  }

  @Post(':id/matches/:matchId/result')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_CHAMPIONS_LEAGUE)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Submit match result and advance winner (Admin)' })
  @ApiResponse({ status: 200, description: 'Result saved, winner advanced' })
  async submitResult(
    @Param('id') id: string,
    @Param('matchId') matchId: string,
    @Body() body: unknown,
  ): Promise<ApiResponseInterface<unknown>> {
    const dto = submitMatchResultSchema.parse(body);
    const data = await this.championsLeagueService.submitResult(id, matchId, dto);
    return response(data, 'Result submitted');
  }

  @Post('matches/:matchId/reschedule')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Request to reschedule a Champions League match' })
  @ApiResponse({ status: 201, description: 'Reschedule request created' })
  async requestReschedule(
    @Param('matchId') matchId: string,
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ): Promise<ApiResponseInterface<unknown>> {
    const dto = createRescheduleRequestSchema.parse(body);
    const data = await this.championsLeagueService.createRescheduleRequest(
      matchId,
      user.id,
      dto,
    );
    return response(data, 'Reschedule request created');
  }

  @Patch('reschedule-requests/:requestId/respond')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Respond to a Champions League reschedule request' })
  @ApiResponse({ status: 200, description: 'Reschedule request responded' })
  async respondToReschedule(
    @Param('requestId') requestId: string,
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ): Promise<ApiResponseInterface<unknown>> {
    const dto = respondRescheduleSchema.parse(body);
    const data = await this.championsLeagueService.respondToRescheduleRequest(
      requestId,
      user.id,
      dto,
    );
    return response(data, 'Reschedule request responded');
  }
}
