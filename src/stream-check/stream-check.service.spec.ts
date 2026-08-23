import { OAuthProvider } from '@prisma/client';
import axios from 'axios';
import { StreamCheckService } from './stream-check.service';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('StreamCheckService.checkForUser', () => {
  const userId = 'user-1';

  const makeDeps = (over?: {
    accounts?: Array<{
      provider: OAuthProvider;
      username: string | null;
      displayName: string | null;
      providerId: string;
    }>;
    helixAuth?: { clientId: string; accessToken: string } | null;
  }) => {
    const prisma: any = {
      oAuthAccount: {
        findMany: jest.fn().mockResolvedValue(over?.accounts ?? []),
      },
    };
    const streamValidation: any = {
      getTwitchHelixAuth: jest
        .fn()
        .mockResolvedValue(
          over?.helixAuth === undefined
            ? { clientId: 'client', accessToken: 'token' }
            : over.helixAuth,
        ),
    };
    return {
      service: new StreamCheckService(prisma, streamValidation),
      prisma,
      streamValidation,
    };
  };

  beforeEach(() => {
    mockedAxios.get.mockReset();
  });

  it('returns unlinked state when no OAuth accounts exist', async () => {
    const { service } = makeDeps({ accounts: [] });
    const result = await service.checkForUser(userId);
    expect(result.twitch).toEqual(
      expect.objectContaining({
        linked: false,
        login: null,
        currentlyLive: false,
        hasArchivedVods: null,
      }),
    );
    expect(result.youtube.linked).toBe(false);
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it('surfaces a server-misconfig error when Helix credentials are missing', async () => {
    const { service } = makeDeps({
      accounts: [
        {
          provider: OAuthProvider.TWITCH,
          username: 'streamer',
          displayName: 'Streamer',
          providerId: '12345',
        },
      ],
      helixAuth: null,
    });
    const result = await service.checkForUser(userId);
    expect(result.twitch.linked).toBe(true);
    expect(result.twitch.login).toBe('streamer');
    expect(result.twitch.error).toMatch(/Twitch Helix credentials/i);
    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it('detects a currently-live channel via Helix /streams', async () => {
    const { service } = makeDeps({
      accounts: [
        {
          provider: OAuthProvider.TWITCH,
          username: 'streamer',
          displayName: 'Streamer',
          providerId: '12345',
        },
      ],
    });
    mockedAxios.get
      .mockResolvedValueOnce({
        data: { data: [{ id: 'live-1', started_at: '2026-06-01T10:00:00Z' }] },
      })
      .mockResolvedValueOnce({ data: { data: [] } });

    const result = await service.checkForUser(userId);
    expect(result.twitch.currentlyLive).toBe(true);
    // No VODs returned ⇒ `null` (unknown) is the right answer — channel may
    // simply be brand new, we don't want to falsely report "VODs disabled".
    expect(result.twitch.hasArchivedVods).toBe(null);
    expect(result.twitch.latestVodAt).toBe(null);
  });

  it('reports VOD presence + latestVodAt when archive videos exist', async () => {
    const { service } = makeDeps({
      accounts: [
        {
          provider: OAuthProvider.TWITCH,
          username: 'streamer',
          displayName: 'Streamer',
          providerId: '12345',
        },
      ],
    });
    mockedAxios.get
      .mockResolvedValueOnce({ data: { data: [] } })
      .mockResolvedValueOnce({
        data: {
          data: [
            { id: 'v1', created_at: '2026-05-30T20:00:00Z', type: 'archive' },
            { id: 'v2', created_at: '2026-05-29T20:00:00Z', type: 'archive' },
          ],
        },
      });

    const result = await service.checkForUser(userId);
    expect(result.twitch.currentlyLive).toBe(false);
    expect(result.twitch.hasArchivedVods).toBe(true);
    expect(result.twitch.latestVodAt).toBe('2026-05-30T20:00:00Z');
  });

  it('returns hasArchivedVods=false when channel has only non-archive videos (clip/highlight) — strong signal VOD storage is off', async () => {
    const { service } = makeDeps({
      accounts: [
        {
          provider: OAuthProvider.TWITCH,
          username: 'streamer',
          displayName: 'Streamer',
          providerId: '12345',
        },
      ],
    });
    mockedAxios.get
      .mockResolvedValueOnce({ data: { data: [] } })
      .mockResolvedValueOnce({
        data: {
          data: [
            { id: 'v1', created_at: '2026-05-30T20:00:00Z', type: 'highlight' },
          ],
        },
      });

    const result = await service.checkForUser(userId);
    expect(result.twitch.hasArchivedVods).toBe(false);
  });

  it('falls back to a soft error toast when Helix is unreachable, never throws', async () => {
    const { service } = makeDeps({
      accounts: [
        {
          provider: OAuthProvider.TWITCH,
          username: 'streamer',
          displayName: 'Streamer',
          providerId: '12345',
        },
      ],
    });
    mockedAxios.get.mockRejectedValueOnce(new Error('ECONNRESET'));

    await expect(service.checkForUser(userId)).resolves.toEqual(
      expect.objectContaining({
        twitch: expect.objectContaining({
          linked: true,
          currentlyLive: false,
          hasArchivedVods: null,
          error: expect.stringMatching(/Helix request failed/),
        }),
      }),
    );
  });

  it('reports YouTube as linked but leaves currentlyLive=null in v1', async () => {
    const { service } = makeDeps({
      accounts: [
        {
          provider: OAuthProvider.YOUTUBE,
          username: 'YTHandle',
          displayName: 'YT Handle',
          providerId: 'UC_xyz',
        },
      ],
    });
    const result = await service.checkForUser(userId);
    expect(result.youtube).toEqual({
      linked: true,
      channelId: 'UC_xyz',
      displayName: 'YT Handle',
      currentlyLive: null,
    });
  });
});
