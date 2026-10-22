import { UserRole } from '@prisma/client';
import { MatchesController } from './matches.controller';

describe('MatchesController chat endpoints', () => {
  const user = { id: 'user-1', role: UserRole.USER };
  function makeController() {
    const matchesService: any = {};
    const matchRoomService: any = {};
    const matchRoomChatService: any = {
      listMessagesByMatch: jest.fn(),
      sendMessageByMatch: jest.fn(),
    };
    const matchAvailabilityService: any = {};

    const controller = new MatchesController(
      matchesService,
      matchRoomService,
      matchRoomChatService,
      matchAvailabilityService,
    );
    return { controller, matchRoomChatService };
  }

  it('lists fixture chat via match-id chat service', async () => {
    const { controller, matchRoomChatService } = makeController();
    matchRoomChatService.listMessagesByMatch.mockResolvedValue({ messages: [], hasMore: false });

    const result = await controller.listMatchChatMessages(
      'match-1',
      user,
      { limit: 50 } as any,
    );

    expect(matchRoomChatService.listMessagesByMatch).toHaveBeenCalledWith(
      'match-1',
      { id: user.id, role: user.role },
      { limit: 50, before: undefined },
    );
    expect(result.data).toEqual({ messages: [], hasMore: false });
  });

  it('sends fixture chat via match-id chat service', async () => {
    const { controller, matchRoomChatService } = makeController();
    matchRoomChatService.sendMessageByMatch.mockResolvedValue({ id: 'm1', text: 'hi' });

    const result = await controller.sendMatchChatMessage(
      'match-1',
      user,
      { text: 'hi' } as any,
    );

    expect(matchRoomChatService.sendMessageByMatch).toHaveBeenCalledWith(
      'match-1',
      { id: user.id, role: user.role },
      'hi',
    );
    expect(result.data).toEqual({ id: 'm1', text: 'hi' });
  });
});

