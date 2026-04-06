import { Logger } from '@nestjs/common';
import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayInit,
} from '@nestjs/websockets';
import { Server } from 'socket.io';
import { PrismaService } from '../database/prisma.service';
import { buildPublicLiveStreamForScores } from '../leagues/spectator-live-eligibility.util';

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@WebSocketGateway({
  namespace: '/spectator',
  cors: { origin: '*', credentials: true },
})
export class SpectatorGateway implements OnGatewayInit {
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(SpectatorGateway.name);

  constructor(private readonly prisma: PrismaService) {}

  afterInit(server: Server) {
    server.use(async (socket, next) => {
      try {
        const auth = socket.handshake.auth as Record<string, unknown>;
        const matchId = typeof auth?.matchId === 'string' ? auth.matchId : '';
        const spectatorId =
          typeof auth?.spectatorId === 'string' ? auth.spectatorId : '';
        if (!matchId || !UUID_V4.test(spectatorId)) {
          return next(new Error('Invalid spectator handshake'));
        }
        const match = await this.prisma.match.findUnique({
          where: { id: matchId },
          select: {
            id: true,
            status: true,
            matchRoom: {
              select: {
                player1StreamPlatform: true,
                player1StreamSubject: true,
                player1StreamActivatedAt: true,
                player2StreamPlatform: true,
                player2StreamSubject: true,
                player2StreamActivatedAt: true,
                streamFeaturedTwitchLogin: true,
                streamFeaturedYoutubeVideoId: true,
                streamLastProbeAt: true,
              },
            },
          },
        });
        if (!match) {
          return next(new Error('Match not found'));
        }
        if (!buildPublicLiveStreamForScores(match.status, match.matchRoom)) {
          return next(new Error('Spectator live window is closed for this match'));
        }
        await socket.join(`spectator:${matchId}`);
        next();
      } catch (err) {
        this.logger.warn(`Spectator WS handshake failed: ${(err as Error).message}`);
        next(new Error('Handshake failed'));
      }
    });
    this.logger.log('Spectator WebSocket gateway initialized');
  }

  broadcastChat(matchId: string, payload: unknown) {
    this.server.to(`spectator:${matchId}`).emit('spectator:chat', payload);
  }

  broadcastPoll(matchId: string, payload: unknown) {
    this.server.to(`spectator:${matchId}`).emit('spectator:poll', payload);
  }
}
