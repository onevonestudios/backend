import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth } from '@nestjs/swagger';
import { SupportService } from './support.service';
import { sendMessageSchema } from './dto/send-message.dto';
import type { SendMessageDto } from './dto/send-message.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole } from '@prisma/client';
import { response } from '../common/utils/response.util';
import type { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';
import { SupportConversationStatus } from '@prisma/client';

@ApiTags('Support')
@Controller('support')
@SkipThrottle()
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class SupportController {
  constructor(private readonly supportService: SupportService) {}

  @Get('conversation')
  @ApiOperation({ summary: 'Get my support conversation (or null if none yet)' })
  @ApiResponse({ status: 200, description: 'Conversation with messages' })
  async getMyConversation(
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.supportService.getConversationForUser(user.id);
    return response(data, 'Conversation retrieved');
  }

  @Post('conversation/messages')
  @ApiOperation({ summary: 'Send a message (creates conversation if needed)' })
  @ApiResponse({ status: 200, description: 'Updated conversation' })
  async sendMessage(
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ): Promise<ApiResponseInterface<unknown>> {
    const dto = sendMessageSchema.parse(body) as SendMessageDto;
    const data = await this.supportService.sendMessageAsUser(user.id, dto.body);
    return response(data, 'Message sent');
  }

  @Post('conversation/read')
  @ApiOperation({ summary: 'Mark all staff replies in my conversation as read' })
  @ApiResponse({ status: 200, description: 'Updated conversation (or null)' })
  async markMyConversationRead(
    @CurrentUser() user: { id: string },
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.supportService.markConversationReadByUser(user.id);
    return response(data, 'Conversation marked as read');
  }

  @Get('conversations')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_SUPPORT)
  @ApiOperation({ summary: 'List support conversations (Admin only)' })
  @ApiResponse({ status: 200, description: 'Paginated list' })
  async listConversations(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const statusFilter =
      status === 'OPEN' || status === 'CLOSED'
        ? (status as SupportConversationStatus)
        : undefined;
    const data = await this.supportService.listConversationsForAdmin({
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
      status: statusFilter,
    });
    return response(data, 'Conversations retrieved');
  }

  @Get('conversations/:id')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_SUPPORT)
  @ApiOperation({ summary: 'Get a conversation by id (Admin only)' })
  @ApiResponse({ status: 200, description: 'Conversation with messages' })
  async getConversation(
    @Param('id') id: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.supportService.getConversationForAdmin(id);
    return response(data, 'Conversation retrieved');
  }

  @Post('conversations/:id/messages')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_SUPPORT)
  @ApiOperation({ summary: 'Reply to a conversation (Admin only)' })
  @ApiResponse({ status: 200, description: 'Updated conversation' })
  async replyToConversation(
    @Param('id') id: string,
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ): Promise<ApiResponseInterface<unknown>> {
    const dto = sendMessageSchema.parse(body) as SendMessageDto;
    const data = await this.supportService.replyAsAdmin(id, user.id, dto.body);
    return response(data, 'Reply sent');
  }

  @Post('conversations/:id/read')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_SUPPORT)
  @ApiOperation({ summary: 'Mark the user messages in a conversation as read (Admin only)' })
  @ApiResponse({ status: 200, description: 'Updated conversation' })
  async markConversationRead(
    @Param('id') id: string,
  ): Promise<ApiResponseInterface<unknown>> {
    const data = await this.supportService.markConversationReadByStaff(id);
    return response(data, 'Conversation marked as read');
  }
}
