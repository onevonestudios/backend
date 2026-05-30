import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { User } from '@prisma/client';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { response } from '../common/utils/response.util';
import { MatchRoomChatService } from './match-room-chat.service';
import {
  SendChatImageDto,
  SendChatMessageDto,
} from './dto/send-chat-message.dto';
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

  @Post(':roomCode/chat/read')
  @ApiOperation({
    summary:
      'Mark all messages from other senders in this match-room chat as read by the current user',
  })
  async markChatRead(
    @Param('roomCode') roomCode: string,
    @CurrentUser() user: User,
  ) {
    const result = await this.chatService.markChatRead(roomCode, {
      id: user.id,
      role: user.role,
    });
    return response(result, 'Chat marked as read');
  }

  @Post(':roomCode/chat/image')
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Send an image attachment in this match-room chat (with an optional caption)',
  })
  async sendImageMessage(
    @Param('roomCode') roomCode: string,
    @CurrentUser() user: User,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: SendChatImageDto,
  ) {
    if (!file) {
      throw new BadRequestException('An image file is required');
    }
    const message = await this.chatService.sendImageMessage(
      roomCode,
      { id: user.id, role: user.role },
      file,
      dto.text,
    );
    return response(message, 'Image sent');
  }
}
