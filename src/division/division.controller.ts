import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { Permission } from '../common/permissions/permission.enum';
import { response } from '../common/utils/response.util';
import { DivisionService } from './division.service';
import { CreateDivisionDto } from './dto/create-division.dto';
import { UpdateDivisionDto } from './dto/update-division.dto';

@ApiTags('Divisions')
@Controller('divisions')
export class DivisionController {
  constructor(private readonly divisionService: DivisionService) {}

  @Get()
  @ApiOperation({ summary: 'List divisions (active only for public)' })
  @ApiResponse({ status: 200, description: 'List of divisions' })
  async list(
    @Query('activeOnly') activeOnly?: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.divisionService.findAll(activeOnly === 'true');
    return response(data, 'Divisions retrieved successfully');
  }

  @Get('active')
  @ApiOperation({ summary: 'Get active divisions only' })
  @ApiResponse({ status: 200, description: 'Active divisions' })
  async getActive(): Promise<ApiResponseInterface<unknown>> {
    const data = await this.divisionService.findAll(true);
    return response(data, 'Active divisions retrieved successfully');
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_DIVISIONS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get division by id (Admin)' })
  @ApiResponse({ status: 200, description: 'Division' })
  async getById(@Param('id') id: string): Promise<ApiResponseInterface<unknown>> {
    const data = await this.divisionService.findById(id);
    return response(data, 'Division retrieved successfully');
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_DIVISIONS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Create division (Admin)' })
  @ApiResponse({ status: 201, description: 'Division created' })
  async create(@Body() dto: CreateDivisionDto): Promise<ApiResponseInterface<unknown>> {
    const data = await this.divisionService.create(dto);
    return response(data, 'Division created successfully');
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_DIVISIONS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Update division (Admin)' })
  @ApiResponse({ status: 200, description: 'Division updated' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateDivisionDto,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.divisionService.update(id, dto);
    return response(data, 'Division updated successfully');
  }
}
