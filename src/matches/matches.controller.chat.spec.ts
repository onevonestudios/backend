import { BadRequestException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { MatchesController } from './matches.controller';

describe('MatchesController chat endpoints', () => {
  const user = { id: 'user-1', role: UserRole.USER };
  const room = { roomCode: 'ROOM12' };

  function makeController() {
    const matchesService: any = {};
    const matchRoomService: any = {
      ensureRoomForMatch: jest.fn(),
    };
    const matchRoomChatService: any = {
      listMessages: jest.fn(),
      sendMessage: jest.fn(),
    };

    const controller = new MatchesController(
      matchesService,
      matchRoomService,
      matchRoomChatService,
    );
    return { controller, matchRoomService, matchRoomChatService };
  }

  it('lists fixture chat via room chat service when room exists', async () => {
    const { controller, matchRoomService, matchRoomChatService } = makeController();
    matchRoomService.ensureRoomForMatch.mockResolvedValue(room);
    matchRoomChatService.listMessages.mockResolvedValue({ messages: [], hasMore: false });

    const result = await controller.listMatchChatMessages(
      'match-1',
      user,
      { limit: 50 } as any,
    );

    expect(matchRoomService.ensureRoomForMatch).toHaveBeenCalledWith('match-1', user.id);
    expect(matchRoomChatService.listMessages).toHaveBeenCalledWith(
      'ROOM12',
      { id: user.id, role: user.role },
      { limit: 50, before: undefined },
    );
    expect(result.data).toEqual({ messages: [], hasMore: false });
  });

  it('throws when sending fixture chat before room is available', async () => {
    const { controller, matchRoomService, matchRoomChatService } = makeController();
    matchRoomService.ensureRoomForMatch.mockResolvedValue(null);

    await expect(
      controller.sendMatchChatMessage('match-1', user, { text: 'hi' } as any),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(matchRoomChatService.sendMessage).not.toHaveBeenCalled();
  });
});

