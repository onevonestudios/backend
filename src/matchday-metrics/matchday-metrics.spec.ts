import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AnalyticsService } from '../analytics/analytics.service';
import { PrismaService } from '../database/prisma.service';
import { MatchdayMetricsController } from './matchday-metrics.controller';
import { MatchdayMetricsService } from './matchday-metrics.service';

const matchId = 'c123456789012345678901234';
const pairedAt = new Date('2026-10-01T08:00:00Z');
const user = { id: 'private-player' };
const body = { matchId, event: 'opened', device: 'android' };
const room = {
  mobileMatchdayV2: true,
  forfeitType: 'NONE',
  match: {
    player1Id: user.id,
    player2Id: 'private-opponent',
    mobileDailyMatch: { pairedAt },
  },
  mobileLobby: { hostId: user.id, url: 'https://private' },
};

function fixture(data: unknown = room) {
  const capture = jest.fn();
  const findFirst = jest.fn().mockResolvedValue(null);
  const service = new MatchdayMetricsService(
    {
      matchRoom: { findUnique: jest.fn().mockResolvedValue(data) },
      mobileDailyMatch: { findFirst },
    } as unknown as PrismaService,
    { capture } as unknown as AnalyticsService,
  );
  return {
    service,
    capture,
    findFirst,
    controller: new MatchdayMetricsController(service),
  };
}

describe('matchday measurements', () => {
  it('times automatic kickoff from the actual pairing and only exports scoped dimensions', async () => {
    const { service, capture } = fixture({
      ...room,
      matchStartedAt: new Date(+pairedAt + 45000),
      mobileStreamEvidence: {
        startedAt: pairedAt.toISOString(),
        streams: [
          { playerId: user.id, platform: 'TWITCH', subject: 'private-channel' },
        ],
        gaps: [{ from: 'private-time', to: null }],
      },
    });
    await service.kickoff({ matchId });
    expect(capture).toHaveBeenCalledTimes(2);
    const [a, b] = capture.mock.calls;
    expect(a[0]).not.toEqual(b[0]);
    expect(a[1]).toBe('mobile_matchday_kickoff');
    expect(a[2]).toMatchObject({
      pairingToKickoffMs: 45000,
      lobbyRole: 'host',
      streamRole: 'streamer',
      evidenceGapCount: 1,
      mobileMatchdayV2: true,
    });
    expect(b[2]).toMatchObject({
      matchKey: a[2].matchKey,
      lobbyRole: 'guest',
      streamRole: 'non_streamer',
    });
    expect(JSON.stringify(capture.mock.calls)).not.toMatch(
      /private|https|c123456789012345678901234/,
    );
  });

  it('uses previous pairings and stored flow, not client claims', async () => {
    const { controller, capture, findFirst } = fixture({
      ...room,
      mobileMatchdayV2: false,
    });
    await controller.record(user, body);
    expect(capture.mock.calls[0][2]).toMatchObject({
      mobileMatchdayV2: false,
      experience: 'first',
      device: 'android',
    });
    findFirst.mockResolvedValue({ id: 'previous' });
    await controller.record(user, body);
    expect(capture.mock.calls[1][2].experience).toBe('returning');
    expect(findFirst.mock.calls[0][0].where.pairedAt).toEqual({ lt: pairedAt });
  });

  it.each([
    { event: 'kickoff' },
    { device: 'https://private' },
    { url: 'secret' },
    { mobileMatchdayV2: false },
  ])('rejects unrestricted or server-only fields %o', async (extra) => {
    const { controller, capture } = fixture();
    await expect(
      controller.record(user, { ...body, ...extra }),
    ).rejects.toThrow(BadRequestException);
    expect(capture).not.toHaveBeenCalled();
  });

  it.each([
    null,
    room,
    { ...room, match: { ...room.match, mobileDailyMatch: null } },
  ])('rejects missing, unrelated and non-mobile matches', async (data) => {
    const { controller, capture } = fixture(data);
    await expect(
      controller.record(data === room ? { id: 'stranger' } : user, body),
    ).rejects.toThrow(NotFoundException);
    expect(capture).not.toHaveBeenCalled();
  });

  it('ignores late actions and unverified disconnects and omits invalid durations', async () => {
    const { controller, service, capture } = fixture({
      ...room,
      matchStartedAt: new Date(+pairedAt - 1),
    });
    for (const event of [
      'manual_action',
      'foreground_return',
      'disconnect_seen',
    ]) {
      await controller.record(user, { ...body, event });
    }
    expect(capture).not.toHaveBeenCalled();
    await service.kickoff({ matchId });
    expect(capture.mock.calls[0][2]).not.toHaveProperty('pairingToKickoffMs');
  });

  it('distinguishes an expired pairing from an unknown outcome', async () => {
    const { service, capture } = fixture({ ...room, status: 'EXPIRED' });
    await service.expired({ matchId });
    expect(capture.mock.calls[0][2]).toMatchObject({
      abandoned: true,
      evidenceGapCount: null,
    });
  });
});
