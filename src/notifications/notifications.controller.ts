import { Controller, Get, Patch, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { NotificationsService } from './notifications.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';

@ApiTags('Notifications')
@Controller('notifications')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'List notifications for current user' })
  @ApiResponse({ status: 200, description: 'Notifications list' })
  async list(
    @CurrentUser() user: { id: string },
    @Query('limit') limit?: string,
    @Query('unreadOnly') unreadOnly?: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.notificationsService.findForUser(
      user.id,
      limit ? parseInt(limit, 10) : 50,
      unreadOnly === 'true',
    );
    return response(data, 'Notifications retrieved successfully');
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Count unread notifications' })
  @ApiResponse({ status: 200, description: 'Unread count' })
  async unreadCount(
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<number>> {
    const count = await this.notificationsService.countUnread(user.id);
    return response(count, 'Unread count retrieved successfully');
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark notification as read' })
  @ApiResponse({ status: 200, description: 'Marked as read' })
  async markAsRead(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<unknown>> {
    await this.notificationsService.markAsRead(id, user.id);
    return response({}, 'Marked as read');
  }

  @Patch('read-all')
  @ApiOperation({ summary: 'Mark all notifications as read' })
  @ApiResponse({ status: 200, description: 'All marked as read' })
  async markAllAsRead(
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<unknown>> {
    await this.notificationsService.markAllAsRead(user.id);
    return response({}, 'All marked as read');
  }
}
