import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { User } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { response } from '../common/utils/response.util';
import { MatchRoomChatService } from './match-room-chat.service';
import { SendChatMessageDto } from './dto/send-chat-message.dto';
import { ListChatMessagesDto } from './dto/list-chat-messages.dto';

@ApiTags('Match Room Chat')
@Controller('match-rooms')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class MatchRoomChatController {
  constructor(private readonly chatService: MatchRoomChatService) {}

  @Get(':roomCode/chat')
  @ApiOperation({
    summary: 'List private match-room chat messages (players + admins only)',
  })
  async listMessages(
    @Param('roomCode') roomCode: string,
    @CurrentUser() user: User,
    @Query() query: ListChatMessagesDto,
  ) {
    const result = await this.chatService.listMessages(
      roomCode,
      { id: user.id, role: user.role },
      { limit: query.limit, before: query.before },
    );
    return response(result, 'Chat messages');
  }

  @Post(':roomCode/chat')
  @ApiOperation({
    summary: 'Send a private match-room chat message (players + admins only)',
  })
  async sendMessage(
    @Param('roomCode') roomCode: string,
    @CurrentUser() user: User,
    @Body() dto: SendChatMessageDto,
  ) {
    const message = await this.chatService.sendMessage(
      roomCode,
      { id: user.id, role: user.role },
      dto.text,
    );
    return response(message, 'Message sent');
  }
}
