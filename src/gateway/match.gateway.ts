import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayInit,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Server, Socket } from 'socket.io';
import { PrismaService } from '../database/prisma.service';
import { ConfigService } from '../config/config.service';
import { AuthenticatedSocket, createWsAuthMiddleware } from './ws-auth.middleware';

@WebSocketGateway({
  namespace: '/matches',
  cors: { origin: '*', credentials: true },
})
export class MatchGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(MatchGateway.name);
  private readonly connectedUsers = new Map<string, Set<string>>();

  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  afterInit(server: Server) {
    server.use(
      createWsAuthMiddleware(this.jwtService, this.prisma, this.configService),
    );
    this.logger.log('Match WebSocket Gateway initialized');
  }

  handleConnection(client: AuthenticatedSocket) {
    const userId = client.user?.id;
    if (!userId) {
      client.disconnect();
      return;
    }

    if (!this.connectedUsers.has(userId)) {
      this.connectedUsers.set(userId, new Set());
    }
    this.connectedUsers.get(userId)!.add(client.id);

    this.logger.debug(`Client connected: ${client.id} (user: ${userId})`);
  }

  handleDisconnect(client: AuthenticatedSocket) {
    const userId = client.user?.id;
    if (userId) {
      const sockets = this.connectedUsers.get(userId);
      if (sockets) {
        sockets.delete(client.id);
        if (sockets.size === 0) {
          this.connectedUsers.delete(userId);
        }
      }
    }
    this.logger.debug(`Client disconnected: ${client.id}`);
  }

  @SubscribeMessage('room:join')
  async handleJoinRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomCode: string },
  ) {
    const userId = (client as AuthenticatedSocket).user.id;
    const socketRoom = `match-room:${data.roomCode}`;
    await client.join(socketRoom);
    this.logger.debug(`User ${userId} joined socket room ${socketRoom}`);
    return { event: 'room:joined', data: { roomCode: data.roomCode } };
  }

  @SubscribeMessage('scores:subscribe')
  async handleScoresSubscribe(@ConnectedSocket() client: Socket) {
    await client.join('scores-feed');
    this.logger.debug(`Client ${client.id} subscribed to scores-feed`);
    return { event: 'scores:subscribed', data: {} };
  }

  @SubscribeMessage('room:score-update')
  handleScoreUpdate(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomCode: string; player1Score: string; player2Score: string },
  ) {
    const socketRoom = `match-room:${data.roomCode}`;
    client.to(socketRoom).emit('room:score-update', {
      player1Score: data.player1Score,
      player2Score: data.player2Score,
    });

    this.persistAndBroadcastScore(data.roomCode, data.player1Score, data.player2Score);
  }

  private async persistAndBroadcastScore(
    roomCode: string,
    rawP1: string,
    rawP2: string,
  ) {
    try {
      const p1 = parseInt(rawP1, 10) || 0;
      const p2 = parseInt(rawP2, 10) || 0;

      const room = await this.prisma.matchRoom.findUnique({
        where: { roomCode },
        select: { matchId: true },
      });

      if (room) {
        await this.prisma.matchRoom.update({
          where: { roomCode },
          data: { livePlayer1Score: p1, livePlayer2Score: p2 },
        });

        this.broadcastToScoresFeed('scores:live-update', {
          matchId: room.matchId,
          player1Score: p1,
          player2Score: p2,
        });
      }
    } catch (err) {
      this.logger.error(
        `Failed to persist live score for room ${roomCode}: ${(err as Error).message}`,
      );
    }
  }

  @SubscribeMessage('room:leave')
  async handleLeaveRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { roomCode: string },
  ) {
    const socketRoom = `match-room:${data.roomCode}`;
    await client.leave(socketRoom);
    return { event: 'room:left', data: { roomCode: data.roomCode } };
  }

  emitToRoom(roomCode: string, event: string, data: Record<string, unknown>) {
    this.server.to(`match-room:${roomCode}`).emit(event, data);
  }

  emitToUser(userId: string, event: string, data: Record<string, unknown>) {
    const sockets = this.connectedUsers.get(userId);
    if (sockets) {
      for (const socketId of sockets) {
        this.server.to(socketId).emit(event, data);
      }
    }
  }

  isUserConnected(userId: string): boolean {
    return this.connectedUsers.has(userId) && this.connectedUsers.get(userId)!.size > 0;
  }

  broadcastToScoresFeed(event: string, data: Record<string, unknown>) {
    this.server.to('scores-feed').emit(event, data);
  }
}
