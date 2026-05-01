import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Socket } from 'socket.io';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';

export interface AuthenticatedSocket extends Socket {
  user: {
    id: string;
    email: string | null;
    role: string;
    skillTier: string;
  };
}

const logger = new Logger('WsAuthMiddleware');

export function createWsAuthMiddleware(
  jwtService: JwtService,
  prisma: PrismaService,
  configService: ConfigService,
) {
  return async (socket: Socket, next: (err?: Error) => void) => {
    const token =
      socket.handshake.auth?.token ||
      socket.handshake.headers?.authorization?.replace('Bearer ', '');

    if (!token) {
      return next(new Error('Missing authentication token'));
    }

    try {
      const payload = jwtService.verify(token, {
        secret: configService.jwt.secret,
      });

      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
        select: { id: true, email: true, role: true, skillTier: true, disabledAt: true },
      });

      if (!user || user.disabledAt) {
        return next(new Error('User not found or disabled'));
      }

      (socket as AuthenticatedSocket).user = {
        id: user.id,
        email: user.email,
        role: user.role,
        skillTier: user.skillTier,
      };
      // So `fetchSockets()` in a room can attribute connections to a user (RemoteSocket carries `data`)
      Object.assign(socket.data, { userId: user.id });
      next();
    } catch (error) {
      logger.warn(`WebSocket auth failed: ${(error as Error).message}`);
      next(new Error('Invalid or expired token'));
    }
  };
}
