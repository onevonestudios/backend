import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { MobilePrizePeriodKind, Platform } from '@prisma/client';
import { z } from 'zod';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { response } from '../common/utils/response.util';
import { FcMobileAccessService } from './fc-mobile-access.service';
import { FcMobileQueueService } from './fc-mobile-queue.service';
import { FcMobilePointsService } from './fc-mobile-points.service';
import { FcMobileConfigService } from './fc-mobile-config.service';
import { periodStartFromKey } from './fc-mobile.helpers';

const profileSchema = z.object({
  platform: z.enum([Platform.ANDROID, Platform.IOS]).nullish(),
  // The access service validates the trimmed IGN and returns mobile-specific errors.
  inGameName: z.string(),
});

const vasStartSchema = z.object({
  phone: z.string().min(10).max(20),
});

export function parsePeriodKind(raw?: string): MobilePrizePeriodKind {
  if (!raw || raw === 'day') return MobilePrizePeriodKind.DAY;
  if (raw === 'month') return MobilePrizePeriodKind.MONTH;
  throw new BadRequestException('period must be day or month');
}

/** `date` is any YYYY-MM-DD in the period (YYYY-MM also works for a month). */
export function parsePeriodQuery(
  kind: MobilePrizePeriodKind,
  raw?: string,
): Date | undefined {
  if (!raw) return undefined;
  try {
    return periodStartFromKey(kind, raw);
  } catch (err) {
    throw new BadRequestException((err as Error).message);
  }
}

@ApiTags('FC Mobile')
@Controller('fc-mobile')
export class FcMobileController {
  constructor(
    private readonly access: FcMobileAccessService,
    private readonly queue: FcMobileQueueService,
    private readonly points: FcMobilePointsService,
    private readonly config: FcMobileConfigService,
  ) {}

  @Get('pricing')
  @Public()
  @ApiOperation({
    summary: 'Day pass price and fixed daily and monthly prizes (coins)',
  })
  async pricing() {
    const config = await this.config.get();
    return response(
      {
        dayPassCoins: config.dayPassCoins,
        dailyPrizeCoins: config.dailyPrizeCoins,
        monthlyPrizeCoins: config.monthlyPrizeCoins,
        monthlyMinPassDays: config.monthlyMinPassDays,
      },
      'Pricing retrieved',
    );
  }

  @Get('leaderboard')
  @Public()
  @ApiOperation({
    summary:
      'Daily or monthly leaderboard. `period` is day (default) or month; `date` is any YYYY-MM-DD in it.',
  })
  async leaderboard(
    @Query('period') period?: string,
    @Query('date') date?: string,
  ) {
    const kind = parsePeriodKind(period);
    return response(
      await this.points.leaderboard(kind, parsePeriodQuery(kind, date)),
      'Leaderboard retrieved',
    );
  }

  @Get('periods')
  @Public()
  @ApiOperation({ summary: 'Recent daily or monthly prize periods' })
  async periods(@Query('period') period?: string) {
    return response(
      await this.points.listPeriods(parsePeriodKind(period)),
      'Periods retrieved',
    );
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Profile, pass, balance, and today and this month totals',
  })
  async me(@CurrentUser() user: { id: string }) {
    return response(await this.access.status(user.id), 'Status retrieved');
  }

  @Get('me/recent-matches')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Last five verified FC Mobile results' })
  async recentMatches(@CurrentUser() user: { id: string }) {
    return response(
      await this.points.recentMatches(user.id),
      'Recent matches retrieved',
    );
  }

  @Put('me/welcome/dismiss')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Dismiss the first-login FC Mobile guide' })
  async dismissWelcome(@CurrentUser() user: { id: string }) {
    await this.access.dismissWelcome(user.id);
    return response(null, 'Welcome guide dismissed');
  }

  @Post('presence')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'FC Mobile presence heartbeat; returns the live players-online count',
  })
  async presence(@CurrentUser() user: { id: string }) {
    return response(
      await this.access.touchPresence(user.id),
      'Presence updated',
    );
  }

  @Post('presence/leave')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Drop this user from the FC Mobile online count' })
  async leavePresence(@CurrentUser() user: { id: string }) {
    await this.access.clearPresence(user.id);
    return response(null, 'Presence cleared');
  }

  @Put('me/profile')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Save In-game Username (IGN) and optional device (ANDROID or IOS)',
  })
  async saveProfile(
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ) {
    const dto = profileSchema.parse(body);
    return response(
      await this.access.saveProfile(user.id, dto.platform, dto.inGameName),
      'Profile saved',
    );
  }

  @Put('me/phone')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Save the account Nigerian phone number' })
  async savePhone(@CurrentUser() user: { id: string }, @Body() body: unknown) {
    const dto = vasStartSchema.parse(body);
    return response(
      await this.access.savePhone(user.id, dto.phone),
      'Phone saved',
    );
  }

  @Post('day-pass')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Buy today’s pass with coins (once per Africa/Lagos day)',
  })
  async buyDayPass(@CurrentUser() user: { id: string }) {
    return response(await this.access.buyDayPass(user.id), 'Day pass ready');
  }

  @Post('day-pass/vas/start')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Confirm the billing phone and return the airtime SMS (1v1 to 2034)',
  })
  async startDayPassVas(
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ) {
    const dto = vasStartSchema.parse(body);
    return response(
      await this.access.startDayPassVas(user.id, dto.phone),
      'Send the SMS from this number',
    );
  }

  @Post('day-pass/vas/complete')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Stub: treat the airtime SMS as billed and grant today’s pass (until the VAS webhook is wired)',
  })
  async completeDayPassVas(@CurrentUser() user: { id: string }) {
    return response(
      await this.access.completeDayPassVas(user.id),
      'Day pass ready',
    );
  }

  @Post('queue')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Start searching for a random opponent' })
  async join(@CurrentUser() user: { id: string }) {
    return response(await this.queue.join(user.id), 'Queue updated');
  }

  @Post('queue/retry-room')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Retry opening the current pairing without starting a new search' })
  async retryRoom(@CurrentUser() user: { id: string }) {
    return response(await this.queue.retryRoom(user.id), 'Queue state');
  }

  @Get('resume')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  async resume(@CurrentUser() user: { id: string }) {
    return response(await this.queue.resume(user.id), 'Mobile room');
  }

  @Get('queue')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Heartbeat while searching; returns the current queue state',
  })
  async poll(@CurrentUser() user: { id: string }) {
    return response(await this.queue.poll(user.id), 'Queue state');
  }

  @Delete('queue')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Stop searching' })
  async cancel(@CurrentUser() user: { id: string }) {
    return response(await this.queue.cancel(user.id), 'Search cancelled');
  }
}
