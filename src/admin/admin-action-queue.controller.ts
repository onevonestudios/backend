import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { response } from '../common/utils/response.util';
import type { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { AdminActionQueueService } from './admin-action-queue.service';
import type { AdminActionQueuePayload } from './admin-action-queue.service';

@ApiTags('Admin')
@Controller('admin/action-queue')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('JWT-auth')
export class AdminActionQueueController {
  constructor(private readonly adminActionQueueService: AdminActionQueueService) {}

  @Get()
  @ApiOperation({
    summary: 'Aggregate admin action queue counts (dashboard / nav badges)',
  })
  async getActionQueue(): Promise<ApiResponseInterface<AdminActionQueuePayload>> {
    const data = await this.adminActionQueueService.getActionQueue();
    return response(data, 'Action queue retrieved');
  }
}
