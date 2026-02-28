import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { AuditService } from './audit.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { UserRole, AuditAction } from '@prisma/client';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';

@ApiTags('Audit')
@Controller('audit')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@RequirePermissions(Permission.VIEW_AUDIT_LOG)
@ApiBearerAuth('JWT-auth')
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get(':id')
  @ApiOperation({ summary: 'Get audit log by ID (Admin only)' })
  @ApiResponse({ status: 200, description: 'Audit log' })
  @ApiResponse({ status: 404, description: 'Audit log not found' })
  async findById(@Param('id') id: string): Promise<ApiResponseInterface<unknown>> {
    const result = await this.auditService.findById(id);
    return response(result, 'Audit log retrieved successfully');
  }

  @Get()
  @ApiOperation({ summary: 'List audit logs (Admin only)' })
  @ApiResponse({ status: 200, description: 'Audit logs list' })
  async findAll(
    @Query('actorId') actorId?: string,
    @Query('action') action?: AuditAction,
    @Query('dateFrom') dateFrom?: string,
    @Query('dateTo') dateTo?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const dateFromDate = dateFrom ? new Date(dateFrom) : undefined;
    const dateToDate = dateTo ? new Date(dateTo) : undefined;
    const { data, total } = await this.auditService.findAll({
      actorId,
      action,
      dateFrom: dateFromDate,
      dateTo: dateToDate,
      limit: limit ? parseInt(limit, 10) : 50,
      offset: offset ? parseInt(offset, 10) : 0,
    });
    return response({ data, total }, 'Audit logs retrieved successfully');
  }
}
