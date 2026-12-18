import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { z } from 'zod';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { response } from '../common/utils/response.util';
import { FcMobileConfigService } from './fc-mobile-config.service';
import { FcMobilePrizeService } from './fc-mobile-prize.service';
import { MAX_PRIZE_PLACES, dayFromKey, todayLagos } from './fc-mobile.helpers';
import { parsePeriodKind, parsePeriodQuery } from './fc-mobile.controller';

const prizeCoinsSchema = z
  .array(z.number().int().min(0).max(100_000_000))
  .min(1)
  .max(MAX_PRIZE_PLACES);

const configSchema = z
  .object({
    dayPassCoins: z.number().int().min(1).max(1_000_000),
    dailyPrizeCoins: prizeCoinsSchema,
    monthlyPrizeCoins: prizeCoinsSchema,
    monthlyMinPassDays: z.number().int().min(1).max(31),
    closeGraceHours: z.number().int().min(0).max(168),
  })
  .partial();

@ApiTags('FC Mobile Admin')
@Controller('fc-mobile/admin')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@RequirePermissions(Permission.VIEW_FC_MOBILE)
@ApiBearerAuth('JWT-auth')
export class FcMobileAdminController {
  constructor(
    private readonly config: FcMobileConfigService,
    private readonly prizes: FcMobilePrizeService,
  ) {}

  @Get('config')
  @ApiOperation({
    summary:
      'Day pass price, fixed daily and monthly prizes, monthly pass days, close grace hours',
  })
  async getConfig() {
    return response(await this.config.get(), 'Config retrieved');
  }

  @Patch('config')
  @RequirePermissions(Permission.MANAGE_FC_MOBILE)
  @ApiOperation({ summary: 'Update FC Mobile price and prizes' })
  async updateConfig(
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ) {
    const dto = configSchema.parse(body);
    return response(await this.config.update(user.id, dto), 'Config updated');
  }

  @Get('periods')
  @ApiOperation({
    summary: 'Daily (`period=day`) or monthly (`period=month`) prize periods',
  })
  async listPeriods(@Query('period') period?: string) {
    return response(
      await this.prizes.adminListPeriods(parsePeriodKind(period)),
      'Periods retrieved',
    );
  }

  @Get('periods/:id')
  @ApiOperation({
    summary:
      'Period prizes, planned or paid winners, qualification, open disputes',
  })
  async periodSummary(@Param('id') id: string) {
    return response(await this.prizes.adminSummary(id), 'Period retrieved');
  }

  @Post('periods/:id/close')
  @RequirePermissions(Permission.MANAGE_FC_MOBILE)
  @ApiOperation({
    summary: 'Close a finished day or month now and pay its prizes',
  })
  async closePeriod(
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return response(
      await this.prizes.closePeriod(id, user.id),
      'Period closed',
    );
  }

  @Get('matches')
  @ApiOperation({
    summary:
      'FC Mobile matches by pairing time. `period` is day or month; `date` is any YYYY-MM-DD in it.',
  })
  async matches(
    @Query('period') period?: string,
    @Query('date') date?: string,
  ) {
    const kind = parsePeriodKind(period);
    const start = parsePeriodQuery(kind, date);
    return response(
      await this.prizes.adminListMatches(start ? { kind, start } : undefined),
      'Matches retrieved',
    );
  }

  @Get('day-passes')
  @ApiOperation({
    summary: 'Day pass sales for one Africa/Lagos day (defaults to today)',
  })
  async dayPasses(@Query('day') day?: string) {
    let parsed: Date;
    try {
      parsed = day ? dayFromKey(day) : todayLagos();
    } catch (err) {
      throw new BadRequestException((err as Error).message);
    }
    return response(
      await this.prizes.adminListDayPasses(parsed),
      'Day passes retrieved',
    );
  }
}
