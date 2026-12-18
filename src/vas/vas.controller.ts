import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { UserRole } from '@prisma/client';
import { VasService } from './vas.service';
import { response } from '../common/utils/response.util';

const createSeasonSchema = z.object({
  name: z.string().min(1),
  dailyEntryCoins: z.number().int().min(0),
  grandPrizeCoins: z.number().int().min(0).default(0),
  prizeFirstCoins: z.number().int().min(0).optional(),
  prizeSecondCoins: z.number().int().min(0).optional(),
  prizeThirdCoins: z.number().int().min(0).optional(),
  pack: z.enum(['OPEN', 'FC']).optional(),
  qualifierDays: z.number().int().min(1).optional(),
  startDate: z.string().datetime(),
  endDate: z.string().datetime(),
});

const subscribeSchema = z.object({
  vasSeasonId: z.string().min(1),
  msisdn: z.string().optional(),
});

const confirmChargeSchema = z.object({
  secret: z.string().min(1),
  userId: z.string().min(1),
  vasSeasonId: z.string().min(1),
  billedKobo: z.number().int().min(0),
  netShareKobo: z.number().int().min(0),
  aggregatorRef: z.string().min(1),
  day: z.string().datetime().optional(),
});

@ApiTags('VAS')
@Controller('vas')
export class VasController {
  constructor(private readonly vas: VasService) {}

  @Get('seasons')
  @Public()
  @ApiOperation({ summary: 'List VAS seasons' })
  async listSeasons() {
    return response(await this.vas.listSeasons(), 'VAS seasons retrieved');
  }

  @Post('seasons')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Create a VAS season (Admin)' })
  async createSeason(@Body() body: unknown) {
    const dto = createSeasonSchema.parse(body);
    const data = await this.vas.createSeason({
      ...dto,
      startDate: new Date(dto.startDate),
      endDate: new Date(dto.endDate),
    });
    return response(data, 'VAS season created');
  }

  @Post('subscribe')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Start a VAS subscription (pending double opt-in)' })
  async subscribe(@CurrentUser() user: { id: string }, @Body() body: unknown) {
    const dto = subscribeSchema.parse(body);
    const data = await this.vas.subscribe(user.id, dto.vasSeasonId, dto.msisdn);
    return response(data, 'Confirm the second SMS to activate');
  }

  @Post('subscribe/confirm')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Second confirmation (double opt-in)' })
  async confirm(@CurrentUser() user: { id: string }, @Body() body: unknown) {
    const dto = subscribeSchema.parse(body);
    const data = await this.vas.confirmDoubleOptIn(user.id, dto.vasSeasonId);
    return response(data, 'VAS subscription active');
  }

  @Post('subscribe/stop')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Stop a VAS daily subscription' })
  async stop(@CurrentUser() user: { id: string }, @Body() body: unknown) {
    const dto = subscribeSchema.parse(body);
    const data = await this.vas.stop(user.id, dto.vasSeasonId);
    return response(data, 'VAS subscription stopped');
  }

  @Public()
  @Post('charges/confirm')
  @ApiOperation({ summary: 'Aggregator webhook: mint net share and debit daily entry' })
  async confirmCharge(@Body() body: unknown) {
    const dto = confirmChargeSchema.parse(body);
    const data = await this.vas.confirmCharge({
      ...dto,
      day: dto.day ? new Date(dto.day) : new Date(),
    });
    return response(data, 'VAS charge recorded');
  }

  @Get('seasons/:id/qualification')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Players who met the daily-entry qualifier' })
  async qualification(@Param('id') id: string) {
    return response(await this.vas.qualification(id), 'Qualification retrieved');
  }
}
