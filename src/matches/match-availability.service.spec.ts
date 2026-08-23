import {
  MatchAvailabilityStatus,
  MatchStatus,
  NotificationType,
} from '@prisma/client';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { MatchAvailabilityService } from './match-availability.service';

describe('MatchAvailabilityService', () => {
  const player1Id = 'user-1';
  const player2Id = 'user-2';
  const matchId = 'match-1';

  const buildMatch = (over?: Partial<{
    status: MatchStatus;
    player1Id: string;
    player2Id: string;
  }>) => ({
    id: matchId,
    player1Id: over?.player1Id ?? player1Id,
    player2Id: over?.player2Id ?? player2Id,
    status: over?.status ?? MatchStatus.SCHEDULED,
    scheduledDate: new Date('2026-06-02T18:00:00.000Z'),
    league: { name: 'Division 1' },
  });

  const makeDeps = (
    matchValue: ReturnType<typeof buildMatch> | null,
    confirmations: any[] = [],
  ) => {
    const prisma: any = {
      match: {
        findUnique: jest.fn().mockResolvedValue(matchValue),
      },
      matchAvailabilityConfirmation: {
        upsert: jest
          .fn()
          .mockImplementation(({ create, update }: any) => ({
            id: 'cnf-1',
            ...(create ?? update),
            note: (create?.note ?? update?.note ?? null) || null,
            updatedAt: new Date('2026-06-01T17:30:00.000Z'),
          })),
        findMany: jest.fn().mockResolvedValue(confirmations),
      },
    };
    const notificationsService: any = {
      create: jest.fn().mockResolvedValue({}),
    };
    const configService: any = { app: { frontendUrl: 'https://app.test' } };
    const service = new MatchAvailabilityService(
      prisma,
      notificationsService,
      configService,
    );
    return { service, prisma, notificationsService };
  };

  describe('setConfirmation', () => {
    it('rejects non-participants', async () => {
      const { service } = makeDeps(buildMatch());
      await expect(
        service.setConfirmation({
          matchId,
          userId: 'someone-else',
          status: MatchAvailabilityStatus.AVAILABLE,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('404s when the match does not exist', async () => {
      const { service } = makeDeps(null);
      await expect(
        service.setConfirmation({
          matchId,
          userId: player1Id,
          status: MatchAvailabilityStatus.AVAILABLE,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it.each([
      MatchStatus.IN_PROGRESS,
      MatchStatus.PENDING_PROOF,
      MatchStatus.COMPLETED,
    ])('rejects status %s as already-too-late', async (status) => {
      const { service } = makeDeps(buildMatch({ status }));
      await expect(
        service.setConfirmation({
          matchId,
          userId: player1Id,
          status: MatchAvailabilityStatus.AVAILABLE,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('upserts AVAILABLE but skips notifying the opponent (happy path is silent)', async () => {
      const { service, prisma, notificationsService } = makeDeps(buildMatch());
      const dto = await service.setConfirmation({
        matchId,
        userId: player1Id,
        status: MatchAvailabilityStatus.AVAILABLE,
        note: '   ',
      });
      expect(dto.status).toBe(MatchAvailabilityStatus.AVAILABLE);
      // Whitespace-only notes are normalized to null.
      expect(dto.note).toBeNull();
      expect(prisma.matchAvailabilityConfirmation.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { matchId_userId: { matchId, userId: player1Id } },
        }),
      );
      expect(notificationsService.create).not.toHaveBeenCalled();
    });

    it.each([
      MatchAvailabilityStatus.RUNNING_LATE,
      MatchAvailabilityStatus.TENTATIVE,
      MatchAvailabilityStatus.UNAVAILABLE,
    ])(
      'notifies the opponent in-app when status is %s (urgent, not silent)',
      async (status) => {
        const { service, notificationsService } = makeDeps(buildMatch());
        await service.setConfirmation({
          matchId,
          userId: player1Id,
          status,
        });
        expect(notificationsService.create).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: player2Id,
            type: NotificationType.MATCH_AVAILABILITY_OPPONENT_UPDATE,
            linkUrl: `https://app.test/dashboard/match-room?matchId=${matchId}`,
            metadata: { matchId, status },
          }),
        );
      },
    );

    it('does not blow up if the notification call throws', async () => {
      const { service, notificationsService } = makeDeps(buildMatch());
      notificationsService.create.mockRejectedValueOnce(new Error('db down'));
      await expect(
        service.setConfirmation({
          matchId,
          userId: player1Id,
          status: MatchAvailabilityStatus.RUNNING_LATE,
        }),
      ).resolves.toMatchObject({
        status: MatchAvailabilityStatus.RUNNING_LATE,
      });
    });
  });

  describe('getForMatch', () => {
    it('returns null for players who have not yet confirmed', async () => {
      const { service } = makeDeps(buildMatch(), [
        {
          matchId,
          userId: player1Id,
          status: MatchAvailabilityStatus.AVAILABLE,
          note: null,
          updatedAt: new Date('2026-06-01T17:30:00.000Z'),
        },
      ]);
      const result = await service.getForMatch(matchId);
      expect(result.player1?.status).toBe(MatchAvailabilityStatus.AVAILABLE);
      expect(result.player2).toBeNull();
    });

    it('404s on unknown match', async () => {
      const { service } = makeDeps(null);
      await expect(service.getForMatch(matchId)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });
});
