import { ConflictException } from '@nestjs/common';
import { AuthService } from './auth.service';

describe('AuthService.registerFcMobile', () => {
  function harness() {
    const users: Array<{
      id: string;
      email: string;
      phone: string | null;
      deleteRequestedAt?: Date | null;
      deletedAt?: Date | null;
    }> = [];
    const prisma: any = {
      user: {
        findFirst: jest.fn(async ({ where }: any) => {
          if (where.phone) return users.find((u) => u.phone === where.phone) ?? null;
          if (where.email) {
            const needle = String(where.email.equals ?? where.email).toLowerCase();
            return (
              users.find((u) => u.email.toLowerCase() === needle) ?? null
            );
          }
          return null;
        }),
        create: jest.fn(async ({ data }: any) => {
          const user = {
            id: `u-${users.length + 1}`,
            email: data.email,
            phone: data.phone ?? null,
            emailVerified: false,
            profile: { displayName: data.profile.create.displayName },
          };
          users.push({
            id: user.id,
            email: user.email,
            phone: user.phone,
          });
          return user;
        }),
      },
      otp: { create: jest.fn(async () => ({})) },
    };
    const profileDisplayName = {
      isTaken: jest.fn(async () => false),
      allocateUnique: jest.fn(async (desired: string) => desired),
    };
    const eventEmitter = { emit: jest.fn() };
    const analytics = { capture: jest.fn() };
    const service = new AuthService(
      prisma,
      {} as any,
      {} as any,
      eventEmitter as any,
      profileDisplayName as any,
      analytics as any,
      {} as any,
    );
    return { service, prisma, users, eventEmitter, analytics, profileDisplayName };
  }

  it('creates a user with email only and an allocated display name', async () => {
    const h = harness();
    const result = await h.service.registerFcMobile({
      email: 'Ace@Example.com',
      password: 'Password1',
    });
    expect(result.user.phone).toBeNull();
    expect(result.user.email).toBe('ace@example.com');
    expect(result.user.displayName).toBe('ace');
    expect(h.profileDisplayName.allocateUnique).toHaveBeenCalledWith('ace');
    expect(h.prisma.user.create).toHaveBeenCalled();
    expect(h.prisma.user.create.mock.calls[0][0].data.phone).toBeUndefined();
    expect(h.prisma.user.create.mock.calls[0][0].data.fcMobileWelcomePending).toBe(true);
    expect(h.eventEmitter.emit).toHaveBeenCalledWith(
      'user.created',
      expect.anything(),
    );
    expect(h.analytics.capture).toHaveBeenCalledWith(
      result.user.id,
      'User Registered',
      { method: 'fc-mobile' },
    );
  });

  it('rejects a duplicate email', async () => {
    const h = harness();
    h.users.push({
      id: 'u0',
      email: 'new@example.com',
      phone: null,
    });
    await expect(
      h.service.registerFcMobile({
        email: 'new@example.com',
        password: 'Password1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
