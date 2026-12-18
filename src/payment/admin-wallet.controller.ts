import { Controller, Get, Post, Patch, Body, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole, NotificationType, WalletTransactionType, WithdrawalStatus } from '@prisma/client';
import { WalletService } from './wallet.service';
import { PaymentService } from './payment.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminAdjustWalletDto } from './dto/admin-adjust-wallet.dto';
import { UpdateWithdrawalStatusDto } from './dto/update-withdrawal-status.dto';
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
    const { userId, amountCoins, description } = dto;
    const result = await this.walletService.adminAdjust(userId, amountCoins, description, {
      actorId: admin.id,
    });

    const isCredit = amountCoins > 0;
    await this.notificationsService.create({
      userId,
      type: NotificationType.WALLET_ADJUSTED,
      title: isCredit ? 'Wallet credited' : 'Wallet debited',
      body: isCredit
        ? `Your wallet was credited ${Math.abs(amountCoins)} coins. ${description.trim()}`
        : `Your wallet was debited ${Math.abs(amountCoins)} coins. ${description.trim()}`,
      linkUrl: '/wallet',
    });

    return response({ balanceCoins: result.balanceCoins }, 'Wallet adjustment applied');
  }

  @Get('withdrawals')
  @ApiOperation({ summary: 'List withdrawal requests (Admin only, paginated)' })
  @ApiResponse({ status: 200, description: 'Paginated withdrawal requests with user info' })
  async getWithdrawals(
    @Query('status') status?: WithdrawalStatus,
    @Query('userId') userId?: string,
    @Query('limit') limitStr?: string,
    @Query('offset') offsetStr?: string,
  ) {
    const limit = limitStr != null ? parseInt(limitStr, 10) : undefined;
    const offset = offsetStr != null ? parseInt(offsetStr, 10) : undefined;
    const result = await this.walletService.getWithdrawalRequestsForAdmin({
      status: status || undefined,
      userId: userId?.trim() || undefined,
      limit,
      offset,
    });
    return response(result, 'Withdrawal requests retrieved');
  }

  @Patch('withdrawals/:id')
  @ApiOperation({ summary: 'Update withdrawal request status (Admin only)' })
  @ApiResponse({ status: 200, description: 'Status updated' })
  async updateWithdrawalStatus(
    @CurrentUser() admin: { id: string },
    @Param('id') id: string,
    @Body() dto: UpdateWithdrawalStatusDto,
  ) {
    const payload = await this.walletService.updateWithdrawalStatus(
      id,
      dto.status as WithdrawalStatus,
      admin.id,
      dto.rejectionReason,
    );
    if (payload && (dto.status === 'COMPLETED' || dto.status === 'REJECTED')) {
      const naira = (payload.payoutKobo / 100).toFixed(0);
      const rejectBody =
        payload.rejectionReason?.trim()
          ? `Your conversion of ${payload.amountCoins} coins (₦${naira}) was rejected. Reason: ${payload.rejectionReason.trim()}. The coins have been credited back to your wallet.`
          : `Your conversion of ${payload.amountCoins} coins (₦${naira}) was rejected. The coins have been credited back to your wallet.`;
      await this.notificationsService.create({
        userId: payload.userId,
        type:
          dto.status === 'COMPLETED'
            ? NotificationType.WITHDRAWAL_REQUEST_COMPLETED
            : NotificationType.WITHDRAWAL_REQUEST_REJECTED,
        title:
          dto.status === 'COMPLETED'
            ? 'Conversion completed'
            : 'Conversion rejected',
        body:
          dto.status === 'COMPLETED'
            ? `Your conversion of ${payload.amountCoins} coins (₦${naira}) has been processed.`
            : rejectBody,
        linkUrl: '/wallet',
      });
    }
    return response({ success: true }, 'Withdrawal status updated');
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
