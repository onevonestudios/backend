import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { GameVersionService } from './game-version.service';
import { CreateGameVersionDto } from './dto/create-game-version.dto';
import { UpdateGameVersionDto } from './dto/update-game-version.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { UserRole } from '@prisma/client';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';

@ApiTags('Game Versions')
@Controller('game-versions')
export class GameVersionController {
  constructor(private readonly gameVersionService: GameVersionService) {}

  @Get()
  @ApiOperation({ summary: 'List game versions (active only for public)' })
  @ApiResponse({ status: 200, description: 'List of game versions' })
  async list(
    @Query('activeOnly') activeOnly?: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const active = activeOnly === 'true';
    const data = await this.gameVersionService.findAll(active);
    return response(data, 'Game versions retrieved successfully');
  }

  @Get('active')
  @ApiOperation({ summary: 'Get active game versions only' })
  @ApiResponse({ status: 200, description: 'Active game versions' })
  async getActive(): Promise<ApiResponseInterface<unknown>> {
    const data = await this.gameVersionService.findAll(true);
    return response(data, 'Active game versions retrieved successfully');
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_GAME_VERSIONS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get game version by id (Admin)' })
  @ApiResponse({ status: 200, description: 'Game version' })
  async getById(@Param('id') id: string): Promise<ApiResponseInterface<unknown>> {
    const data = await this.gameVersionService.findById(id);
    return response(data, 'Game version retrieved successfully');
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_GAME_VERSIONS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Create game version (Admin)' })
  @ApiResponse({ status: 201, description: 'Game version created' })
  async create(
    @Body() dto: CreateGameVersionDto,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.gameVersionService.create({
      code: dto.code,
      name: dto.name,
      order: dto.order,
    });
    return response(data, 'Game version created successfully');
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.MANAGE_GAME_VERSIONS)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Update game version (Admin)' })
  @ApiResponse({ status: 200, description: 'Game version updated' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateGameVersionDto,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.gameVersionService.update(id, {
      name: dto.name,
      order: dto.order,
      isActive: dto.isActive,
    });
    return response(data, 'Game version updated successfully');
  }
}
