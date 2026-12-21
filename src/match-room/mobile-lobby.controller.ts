import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { response } from '../common/utils/response.util';
import { MatchRoomService } from './match-room.service';
import {
  MobileLobbyService,
  type MobileLobbyCommand,
} from './mobile-lobby.service';

@ApiTags('Match Rooms')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('match-rooms/:roomCode/mobile-lobby')
export class MobileLobbyController {
  constructor(
    private readonly lobby: MobileLobbyService,
    private readonly rooms: MatchRoomService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async get(
    @Param('roomCode') roomCode: string,
    @CurrentUser() user: { id: string },
  ) {
    return response(await this.lobby.get(roomCode, user.id), 'Mobile lobby');
  }

  @Post()
  @Header('Cache-Control', 'private, no-store')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['action', 'revision'],
      properties: {
        action: {
          type: 'string',
          enum: ['claim', 'takeover', 'share', 'confirm', 'release', 'ready'],
        },
        revision: { type: 'integer', minimum: 0 },
        code: { type: 'string', maxLength: 128 },
        url: { type: 'string', maxLength: 2048 },
        side: { type: 'string', enum: ['HOME', 'AWAY'] },
        kitColor: { type: 'string', minLength: 1, maxLength: 64 },
      },
    },
  })
  async update(
    @Param('roomCode') roomCode: string,
    @CurrentUser() user: { id: string },
    @Body() command: MobileLobbyCommand,
  ) {
    const lobby = await this.lobby.update(roomCode, user.id, command);
    if (command.action === 'ready' && lobby.confirmedPlayer1 && lobby.confirmedPlayer2) {
      await this.rooms.tryQuickKickoff(roomCode);
    }
    return response(lobby, 'Mobile lobby updated');
  }
}
