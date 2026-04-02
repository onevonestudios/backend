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
  Header,
  DefaultValuePipe,
  ParseIntPipe,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { LeaguesService } from './leagues.service';
import { CreateLeagueDto } from './dto/create-league.dto';
import { UpdateLeagueDto } from './dto/update-league.dto';
import { BulkUpdateStatusDto, bulkUpdateStatusSchema } from './dto/bulk-update-status.dto';
import { bulkUpdateLeagueSchema } from './dto/bulk-update-league.dto';
import { BulkRegenerateFixturesDto, bulkRegenerateFixturesSchema } from './dto/bulk-regenerate-fixtures.dto';
import { RegisterLeagueDto } from './dto/register-league.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { UserRole, LeagueStatus, SkillTier } from '@prisma/client';
import { SkipThrottle } from '@nestjs/throttler';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { PaymentService } from '../payment/payment.service';

@ApiTags('Leagues')
@Controller('leagues')
export class LeaguesController {
  constructor(
    private readonly leaguesService: LeaguesService,
    private readonly paymentService: PaymentService,
  ) {}

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.CREATE_LEAGUE)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Create a new league (Admin only)' })
  @ApiResponse({ status: 201, description: 'League created successfully' })
  async createLeague(@Body() createLeagueDto: CreateLeagueDto) {
    return this.leaguesService.createLeague(createLeagueDto);
  }

  @SkipThrottle()
  @Public()
  @Get()
  @ApiOperation({ summary: 'Get all leagues' })
  @ApiResponse({ status: 200, description: 'Leagues retrieved successfully' })
  async getAllLeagues(
    @Query('tier') tier?: string,
    @Query('platform') platform?: string,
    @Query('gameVersion') gameVersion?: string,
    @Query('status') status?: string,
    @Query('seasonId') seasonId?: string,
    @Query('allSeasons') allSeasons?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.leaguesService.getAllLeagues(
      tier,
      platform,
      gameVersion,
      status,
      seasonId,
      allSeasons === 'true' || allSeasons === '1',
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 6,
    );
    return response(result, 'Leagues retrieved successfully');
  }

  @SkipThrottle()
  @Public()
  @Get('scores/season')
  @ApiOperation({ summary: 'Get active-season scores grouped by league and date' })
  @ApiResponse({ status: 200, description: 'Active-season scores retrieved successfully' })
  async getActiveSeasonScores(
    @Query('date') date?: string,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.leaguesService.getActiveSeasonScores(date);
    return response(result, 'Active-season scores retrieved successfully');
  }

  @SkipThrottle()
  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get my leagues with upcoming matches' })
  @ApiResponse({ status: 200, description: 'My leagues and schedule retrieved successfully' })
  async getMyLeagues(@CurrentUser() user: any): Promise<ApiResponseInterface<any>> {
    const result = await this.leaguesService.getMyLeaguesWithUpcomingMatches(user.id);
    return response(result, 'My leagues retrieved successfully');
  }

  @Get('me/calendar')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @ApiOperation({ summary: 'Get my matches as iCal (calendar export)' })
  @ApiResponse({ status: 200, description: 'iCal file' })
  async getMyCalendar(@CurrentUser() user: any): Promise<string> {
    const matches = await this.leaguesService.getMyMatchesForCalendar(user.id);
    const lines: string[] = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//oneVoneStudios//EN',
      'CALSCALE:GREGORIAN',
    ];
    for (const m of matches) {
      const start = new Date(m.scheduledDate);
      const end = new Date(start.getTime() + 90 * 60 * 1000);
      const formatUtc = (d: Date) =>
        d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      const summary = `League: ${m.leagueName} vs ${m.opponentName}`.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,');
      lines.push(
        'BEGIN:VEVENT',
        `UID:match-${m.id}@onevone.play`,
        `DTSTAMP:${formatUtc(new Date())}`,
        `DTSTART:${formatUtc(start)}`,
        `DTEND:${formatUtc(end)}`,
        `SUMMARY:${summary}`,
        'END:VEVENT',
      );
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n');
  }

  @Get('registrations-due-refund')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_FINANCIALS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List registrations due refund (Admin only), paginated' })
  @ApiResponse({ status: 200, description: 'Paginated registrations eligible for refund' })
  async getRegistrationsDueRefund(
    @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('search') search?: string,
    @Query('tier') tier?: string,
    @Query('divisionId') divisionId?: string,
  ) {
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(100, Math.max(1, limit));
    const validTier = tier && Object.values(SkillTier).includes(tier as SkillTier)
      ? (tier as SkillTier)
      : undefined;
    const result = await this.leaguesService.getRegistrationsDueRefund({
      page: safePage,
      limit: safeLimit,
      search: search?.trim() || undefined,
      tier: validTier,
      divisionId: divisionId || undefined,
    });
    return response(result, 'Registrations due refund retrieved');
  }

  @SkipThrottle()
  @Public()
  @Get(':id')
  @ApiOperation({ summary: 'Get league by ID' })
  @ApiResponse({ status: 200, description: 'League retrieved successfully' })
  async getLeagueById(@Param('id') id: string): Promise<ApiResponseInterface<any>> {
    const result = await this.leaguesService.getLeagueById(id);
    return response(result, 'League retrieved successfully');
  }

  @Post(':id/register')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Register for a league' })
  @ApiResponse({ status: 201, description: 'Registration successful' })
  async registerForLeague(
    @Param('id') leagueId: string,
    @CurrentUser() user: any,
    @Body() body: RegisterLeagueDto | Record<string, unknown>,
  ) {
    const payWithWallet = (body as { payWithWallet?: boolean })?.payWithWallet;
    return this.leaguesService.registerForLeague(user.id, {
      leagueId,
      payWithWallet,
    });
  }

  @Put('registrations/:id/withdraw')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Leave league (withdraw own registration). Allowed only while league registration is open.' })
  @ApiResponse({ status: 200, description: 'Registration withdrawn' })
  async withdrawRegistration(@Param('id') id: string, @CurrentUser() user: any) {
    const result = await this.leaguesService.withdrawRegistration(id, user.id);
    return response(result, 'Registration withdrawn');
  }

  @Put('registrations/:id/approve')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.APPROVE_REGISTRATION)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Approve league registration (Admin only)' })
  @ApiResponse({ status: 200, description: 'Registration approved' })
  async approveRegistration(@Param('id') id: string) {
    return this.leaguesService.approveRegistration(id);
  }

  @Put('registrations/:id/reject')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.APPROVE_REGISTRATION)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Reject league registration (Admin only)' })
  @ApiResponse({ status: 200, description: 'Registration rejected' })
  async rejectRegistration(@Param('id') id: string) {
    return this.leaguesService.rejectRegistration(id);
  }

  @Post('registrations/:id/confirm-payment')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.CONFIRM_REGISTRATION_PAYMENT)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Confirm payment from Stripe (Admin only)' })
  @ApiResponse({ status: 200, description: 'Payment confirmed from Stripe' })
  async confirmRegistrationPayment(@Param('id') id: string) {
    return this.paymentService.confirmPaymentForLeagueRegistration(id);
  }

  @Post('registrations/:id/refund')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_FINANCIALS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Issue refund for withdrawn registration (Admin only)' })
  @ApiResponse({ status: 200, description: 'Refund issued' })
  async refundWithdrawnRegistration(@Param('id') id: string): Promise<ApiResponseInterface<{ refundedCents: number }>> {
    const result = await this.leaguesService.refundWithdrawnRegistration(id);
    return response(result, 'Refund issued');
  }

  @Post(':id/registrations/approve-all')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.APPROVE_REGISTRATION)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Approve all pending registrations for a league (Admin only)' })
  @ApiResponse({ status: 200, description: 'Registrations approved' })
  async approveAllRegistrations(@Param('id') leagueId: string) {
    return this.leaguesService.approveAllRegistrations(leagueId);
  }

  @Post(':id/generate-fixtures')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.GENERATE_FIXTURES)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Generate round-robin fixtures for a league (Admin only)' })
  @ApiResponse({ status: 201, description: 'Fixtures generated successfully' })
  async generateFixtures(@Param('id') id: string): Promise<ApiResponseInterface<{ matchCount: number; playerCount: number }>> {
    const result = await this.leaguesService.generateFixtures(id);
    return response(result, 'Fixtures generated successfully');
  }

  @Post(':id/regenerate-fixtures')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.GENERATE_FIXTURES)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Regenerate fixtures when league not in progress and all fixtures SCHEDULED (Admin only)' })
  @ApiResponse({ status: 200, description: 'Fixtures regenerated successfully' })
  async regenerateFixtures(@Param('id') id: string): Promise<ApiResponseInterface<{ matchCount: number; playerCount: number }>> {
    const result = await this.leaguesService.regenerateFixtures(id);
    return response(result, 'Fixtures regenerated successfully');
  }

  @Post('bulk-regenerate-fixtures')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.GENERATE_FIXTURES)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Bulk regenerate fixtures for multiple leagues (Admin only)' })
  @ApiResponse({ status: 200, description: 'Fixtures regeneration completed' })
  async bulkRegenerateFixtures(
    @Body() body: unknown,
  ): Promise<ApiResponseInterface<{ successCount: number; failCount: number; results: Array<{ leagueId: string; success: boolean; matchCount?: number; playerCount?: number; error?: string }> }>> {
    const dto = bulkRegenerateFixturesSchema.parse(body) as BulkRegenerateFixturesDto;
    const result = await this.leaguesService.bulkRegenerateFixtures(dto.leagueIds);
    return response(result, `Regenerated fixtures for ${result.successCount} league(s), ${result.failCount} failed`);
  }

  @Patch('bulk-status')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.BULK_UPDATE_LEAGUES)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Bulk update league status (Admin only)' })
  @ApiResponse({ status: 200, description: 'League statuses updated' })
  async bulkUpdateLeagueStatus(
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<{ updatedCount: number; leagueIds: string[] }>> {
    const dto = bulkUpdateStatusSchema.parse(body) as BulkUpdateStatusDto;
    const result = await this.leaguesService.bulkUpdateLeagueStatus(dto.leagueIds, dto.status, user.id);
    return response(result, `${result.updatedCount} league(s) updated`);
  }

  @Patch('bulk')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.BULK_UPDATE_LEAGUES)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Bulk update league details – dates and/or status (Admin only)' })
  @ApiResponse({ status: 200, description: 'Leagues updated' })
  async bulkUpdateLeagues(
    @Body() body: unknown,
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<{ updatedCount: number; leagueIds: string[] }>> {
    const dto = bulkUpdateLeagueSchema.parse(body);
    const { leagueIds, ...updateFields } = dto;
    const result = await this.leaguesService.bulkUpdateLeagues(leagueIds, updateFields, user.id);
    return response(result, `${result.updatedCount} league(s) updated`);
  }

  @Put(':id/status')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.UPDATE_LEAGUE_STATUS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Update league status (Admin only)' })
  @ApiResponse({ status: 200, description: 'League status updated' })
  async updateLeagueStatus(
    @Param('id') id: string,
    @Body('status') status: LeagueStatus,
    @CurrentUser() user: { id: string },
  ) {
    return this.leaguesService.updateLeagueStatus(id, status, user.id);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.EDIT_LEAGUE)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Update league (Admin only)' })
  @ApiResponse({ status: 200, description: 'League updated' })
  async updateLeague(
    @Param('id') id: string,
    @Body() updateLeagueDto: UpdateLeagueDto,
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.leaguesService.updateLeague(id, updateLeagueDto, user.id);
    return response(result, 'League updated successfully');
  }
}

