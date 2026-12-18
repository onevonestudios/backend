import {
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { TriviaChannel, TriviaPack } from '@prisma/client';
import { z } from 'zod';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { TriviaService } from './trivia.service';
import { response } from '../common/utils/response.util';

const packQuery = z.enum(['OPEN', 'FC']).default('OPEN');

const unlockSchema = z.object({
  pack: z.enum(['OPEN', 'FC']).default('OPEN'),
});

const lockSchema = z.object({
  pack: z.enum(['OPEN', 'FC']).optional(),
  displayIndex: z.number().int().min(0).max(3),
  knockoutMatchId: z.string().optional(),
});

const smsSchema = z.object({
  secret: z.string().min(1),
  msisdn: z.string().min(7),
  text: z.string().min(1).max(480),
});

@ApiTags('Trivia')
@Controller('trivia')
export class TriviaController {
  constructor(private readonly trivia: TriviaService) {}

  @Get('seasons')
  @Public()
  @ApiOperation({ summary: 'List open and completed trivia seasons' })
  async seasons() {
    return response(await this.trivia.listPublicSeasons(), 'Trivia seasons retrieved');
  }

  @Get('leaderboard')
  @Public()
  @ApiOperation({ summary: 'Season leaderboard (points, then fewer wrong, then earlier finish)' })
  async leaderboard(@Query('seasonId') seasonId: string) {
    const id = z.string().min(1).parse(seasonId);
    return response(await this.trivia.leaderboard(id), 'Leaderboard retrieved');
  }

  @Get('today')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Today’s questions without answers' })
  async today(
    @CurrentUser() user: { id: string },
    @Query('pack') packRaw?: string,
  ) {
    const pack = packQuery.parse(packRaw ?? 'OPEN') as TriviaPack;
    return response(await this.trivia.today(user.id, pack), 'Today retrieved');
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'My standing for a pack' })
  async me(
    @CurrentUser() user: { id: string },
    @Query('pack') packRaw?: string,
  ) {
    const pack = packQuery.parse(packRaw ?? 'OPEN') as TriviaPack;
    return response(await this.trivia.myStanding(user.id, pack), 'Standing retrieved');
  }

  @Post('unlock')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Debit today’s entry (wallet or prior VAS charge) and unlock the round' })
  async unlock(@CurrentUser() user: { id: string }, @Body() body: unknown) {
    const dto = unlockSchema.parse(body ?? {});
    const data = await this.trivia.unlockToday(user.id, dto.pack as TriviaPack, TriviaChannel.APP);
    return response(data, 'Today unlocked');
  }

  @Post('attempts')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Lock one answer (no changes after lock)' })
  async lock(@CurrentUser() user: { id: string }, @Body() body: unknown) {
    const dto = lockSchema.parse(body);
    const data = await this.trivia.lockAnswer(user.id, {
      pack: dto.pack as TriviaPack | undefined,
      displayIndex: dto.displayIndex,
      knockoutMatchId: dto.knockoutMatchId,
      channel: TriviaChannel.APP,
    });
    return response(data, 'Answer locked');
  }

  @Get('knockout')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'My FC knockout match for the current window' })
  async knockout(@CurrentUser() user: { id: string }) {
    return response(await this.trivia.knockoutToday(user.id), 'Knockout retrieved');
  }

  @Get('knockout/bracket')
  @Public()
  @ApiOperation({ summary: 'FC trivia knockout bracket' })
  async bracket(@Query('seasonId') seasonId: string) {
    const id = z.string().min(1).parse(seasonId);
    return response(await this.trivia.getKnockout(id), 'Bracket retrieved');
  }

  @Public()
  @Post('play')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @ApiOperation({ summary: 'Start the open quiz with a phone number (no account)' })
  async startPlay(@Body() body: unknown) {
    const dto = z.object({ phone: z.string().min(7).max(20) }).parse(body);
    return response(await this.trivia.startPhonePlay(dto.phone), 'Ready to play');
  }

  @Public()
  @Get('play/today')
  @ApiOperation({ summary: 'Today’s open quiz for a phone session' })
  async playToday(@Headers('x-trivia-play') token?: string) {
    return response(await this.trivia.phoneToday(token ?? ''), 'Today retrieved');
  }

  @Public()
  @Post('play/answer')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiOperation({ summary: 'Lock an open-quiz answer for a phone session' })
  async playAnswer(@Headers('x-trivia-play') token: string | undefined, @Body() body: unknown) {
    const dto = z.object({ displayIndex: z.number().int().min(0).max(3) }).parse(body);
    return response(await this.trivia.phoneAnswer(token ?? '', dto.displayIndex), 'Answer locked');
  }

  @Public()
  @Post('play/unlock')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @ApiOperation({ summary: 'Pay today’s open-quiz entry from a phone guest wallet' })
  async playUnlock(@Headers('x-trivia-play') token?: string) {
    return response(await this.trivia.phoneUnlock(token ?? ''), 'Today unlocked');
  }

  @Public()
  @Post('sms')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @ApiOperation({ summary: 'Aggregator inbound SMS (PLAY / A–D / SCORE / HELP / STOP)' })
  async sms(@Body() body: unknown) {
    const dto = smsSchema.parse(body);
    const data = await this.trivia.handleSms(dto);
    return response(data, 'SMS processed');
  }
}
