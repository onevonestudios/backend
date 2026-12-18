import { Body, Controller, Get, Param, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { z } from 'zod';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { response } from '../common/utils/response.util';
import { PromotionalCardsService } from './promotional-cards.service';

const updateRateSchema = z.object({
  referencePriceCoins: z.number().int().min(1),
  listingMarginBps: z.number().int().min(0).max(10_000),
  maxListingWindowHours: z.number().int().min(1).nullable(),
});

@ApiTags('Admin — Promotional marketplace rates')
@Controller('admin/promotional-cards/marketplace-rates')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@RequirePermissions(Permission.VIEW_FINANCIALS)
@ApiBearerAuth('JWT-auth')
export class AdminPromotionalMarketplaceRatesController {
  constructor(private readonly promotionalCards: PromotionalCardsService) {}

  @Get()
  @ApiOperation({ summary: 'List standard rates and listing margins per promotional card catalog' })
  async list() {
    const data = await this.promotionalCards.listMarketplaceRatesAdmin();
    return response(data, 'Marketplace rates loaded');
  }

  @Put(':catalogId')
  @ApiOperation({ summary: 'Upsert marketplace rate for a catalog row' })
  async update(@Param('catalogId') catalogId: string, @Body() body: unknown) {
    const dto = updateRateSchema.parse(body);
    const data = await this.promotionalCards.updateMarketplaceRateAdmin(catalogId, dto);
    return response(data, 'Marketplace rate updated');
  }
}
