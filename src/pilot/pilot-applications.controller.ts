import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Permission } from '../common/permissions/permission.enum';
import { response } from '../common/utils/response.util';
import type { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { CreatePilotApplicationDto } from './dto/create-pilot-application.dto';
import { parsePilotApplicationsAdminQuery } from './dto/list-pilot-applications-admin.query';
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

  @Get('admin')
  @SkipThrottle()
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_PILOT_APPLICATIONS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'List pilot applications (admin)' })
  async listAdmin(
    @Query() query: Record<string, string | string[] | undefined>,
  ): Promise<ApiResponseInterface<unknown>> {
    const q = parsePilotApplicationsAdminQuery(query);
    const data = await this.pilotApplicationsService.findAllForAdmin(q);
    return response(data, 'Pilot applications retrieved successfully');
  }

  @Public()
  @Post()
  @ApiOperation({ summary: 'Submit pilot program application' })
  async create(@Body() dto: CreatePilotApplicationDto) {
    const data = await this.pilotApplicationsService.create(dto);
    return response(data, 'Application received. Check your email for confirmation.');
  }
}
