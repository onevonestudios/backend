import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { MatchdayMetricsService } from './matchday-metrics.service';

const observation = z
  .object({
    matchId: z.string().regex(/^[a-z0-9]{20,32}$/),
    event: z.enum([
      'opened',
      'manual_action',
      'foreground_return',
      'disconnect_seen',
      'closed',
    ]),
    device: z.enum(['ios', 'android', 'other']),
  })
  .strict();

export type Observation = z.infer<typeof observation>;

@Controller('matchday-metrics')
@UseGuards(JwtAuthGuard)
export class MatchdayMetricsController {
  constructor(private readonly metrics: MatchdayMetricsService) {}

  @Post()
  @HttpCode(204)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async record(@CurrentUser() user: { id: string }, @Body() body: unknown) {
    const parsed = observation.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException('Invalid matchday observation');
    await this.metrics.observe(user.id, parsed.data);
  }
}
