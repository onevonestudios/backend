import { Body, Controller, Get, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Public } from '../common/decorators/public.decorator';
import { response } from '../common/utils/response.util';
import { CreatePilotApplicationDto } from './dto/create-pilot-application.dto';
import { PilotApplicationsService } from './pilot-applications.service';

@ApiTags('Pilot')
@Controller('pilot-applications')
@Throttle({ default: { limit: 10, ttl: 60000 } })
export class PilotApplicationsController {
  constructor(private readonly pilotApplicationsService: PilotApplicationsService) {}

  @Public()
  @Get('meta')
  @SkipThrottle()
  @ApiOperation({ summary: 'Pilot form options (countries, platforms, skill levels)' })
  getMeta() {
    return response(this.pilotApplicationsService.getMeta(), 'OK');
  }

  @Public()
  @Post()
  @ApiOperation({ summary: 'Submit pilot program application' })
  async create(@Body() dto: CreatePilotApplicationDto) {
    const data = await this.pilotApplicationsService.create(dto);
    return response(data, 'Application received. Check your email for confirmation.');
  }
}
