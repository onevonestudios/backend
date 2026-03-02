import { Controller, Get, Post, Body, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole, NotificationType, WalletTransactionType } from '@prisma/client';
import { WalletService } from './wallet.service';
import { PaymentService } from './payment.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminAdjustWalletDto } from './dto/admin-adjust-wallet.dto';
import { response } from '../common/utils/response.util';

@ApiTags('Admin – Wallet')
@Controller('admin/wallet')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@RequirePermissions(Permission.VIEW_FINANCIALS)
@ApiBearerAuth('JWT-auth')
export class AdminWalletController {
  constructor(
    private readonly walletService: WalletService,
    private readonly paymentService: PaymentService,
    private readonly notificationsService: NotificationsService,
  ) {}

  @Get('transactions')
  @ApiOperation({ summary: 'List all wallet transactions (Admin only, paginated)' })
  @ApiResponse({ status: 200, description: 'Paginated transaction list with user info' })
  async getTransactions(
    @Query('userId') userId?: string,
    @Query('type') type?: WalletTransactionType,
    @Query('dateFrom') dateFromStr?: string,
    @Query('dateTo') dateToStr?: string,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
  ) {
    const dateFrom = dateFromStr?.trim() ? new Date(dateFromStr) : undefined;
    const dateTo = dateToStr?.trim() ? new Date(dateToStr) : undefined;
    const limit = limitStr != null ? parseInt(limitStr, 10) : undefined;
    const offset = offsetStr != null ? parseInt(offsetStr, 10) : undefined;
    const result = await this.walletService.getAllTransactionsForAdmin({
      userId: userId?.trim() || undefined,
      type: type || undefined,
      dateFrom: dateFrom && !Number.isNaN(dateFrom.getTime()) ? dateFrom : undefined,
      dateTo: dateTo && !Number.isNaN(dateTo.getTime()) ? dateTo : undefined,
      limit,
      offset,
    });
    return response(result, 'Wallet transactions retrieved');
  }

  @Post('adjust')
  @ApiOperation({ summary: 'Credit or debit a user wallet (Admin only)' })
  @ApiResponse({ status: 200, description: 'Adjustment applied; returns new balance' })
  async adjust(
    @CurrentUser() admin: { id: string },
    @Body() dto: AdminAdjustWalletDto,
  ) {
    const { userId, amountCents, description } = dto;
    const result = await this.walletService.adminAdjust(userId, amountCents, description, {
      actorId: admin.id,
    });

    const isCredit = amountCents > 0;
    const amountDollars = (Math.abs(amountCents) / 100).toFixed(2);
    await this.notificationsService.create({
      userId,
      type: NotificationType.WALLET_ADJUSTED,
      title: isCredit ? 'Wallet credited' : 'Wallet debited',
      body: isCredit
        ? `Your wallet was credited $${amountDollars}. ${description.trim()}`
        : `Your wallet was debited $${amountDollars}. ${description.trim()}`,
      linkUrl: '/wallet',
    });

    return response({ balanceCents: result.balanceCents }, 'Wallet adjustment applied');
  }

  @Get('donations')
  @ApiOperation({ summary: 'List support donations (Admin only, paginated)' })
  @ApiResponse({ status: 200, description: 'Paginated support donations with user info' })
  async getDonations(
    @Query('userId') userId?: string,
    @Query('dateFrom') dateFromStr?: string,
    @Query('dateTo') dateToStr?: string,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
  ) {
    const dateFrom = dateFromStr?.trim() ? new Date(dateFromStr) : undefined;
    const dateTo = dateToStr?.trim() ? new Date(dateToStr) : undefined;
    const limit = limitStr != null ? parseInt(limitStr, 10) : undefined;
    const offset = offsetStr != null ? parseInt(offsetStr, 10) : undefined;
    const result = await this.paymentService.getSupportDonationsForAdmin({
      userId: userId?.trim() || undefined,
      dateFrom: dateFrom && !Number.isNaN(dateFrom.getTime()) ? dateFrom : undefined,
      dateTo: dateTo && !Number.isNaN(dateTo.getTime()) ? dateTo : undefined,
      limit,
      offset,
    });
    return response(result, 'Support donations retrieved');
  }
}
