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
import {
  MobileLobbyService,
  type MobileLobbyCommand,
} from './mobile-lobby.service';

@ApiTags('Match Rooms')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('match-rooms/:roomCode/mobile-lobby')
export class MobileLobbyController {
  constructor(private readonly lobby: MobileLobbyService) {}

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
          enum: ['claim', 'takeover', 'share', 'confirm', 'release'],
        },
        revision: { type: 'integer', minimum: 0 },
        code: { type: 'string', maxLength: 128 },
        url: { type: 'string', maxLength: 2048 },
      },
    },
  })
  async update(
    @Param('roomCode') roomCode: string,
    @CurrentUser() user: { id: string },
    @Body() command: MobileLobbyCommand,
  ) {
    return response(
      await this.lobby.update(roomCode, user.id, command),
      'Mobile lobby updated',
    );
  }
}
