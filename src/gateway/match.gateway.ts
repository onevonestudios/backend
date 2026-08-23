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
  /**
   * How many live Socket.IO connections each user has in `match-room:{code}`.
   * (A user in the room on two tabs has count 2 until both disconnect or leave.)
   */
  private readonly matchRoomSocketPresence = new Map<
    string,
    Map<string, number>
  >();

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

  private normalizeMatchRoomCode(roomCode: string): string {
    return roomCode.trim().toUpperCase();
  }

  handleDisconnect(client: AuthenticatedSocket) {
    const uid = client.user?.id;
    if (uid) {
      for (const room of client.rooms) {
        if (room.startsWith('match-room:')) {
          const code = this.normalizeMatchRoomCode(
            room.slice('match-room:'.length),
          );
          const byUser = this.matchRoomSocketPresence.get(code);
          if (byUser) {
            const n = (byUser.get(uid) ?? 0) - 1;
            if (n <= 0) {
              byUser.delete(uid);
            } else {
              byUser.set(uid, n);
            }
            if (byUser.size === 0) {
              this.matchRoomSocketPresence.delete(code);
            }
          }
        }
      }
    }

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
    const code = this.normalizeMatchRoomCode(data.roomCode);
    const socketRoom = `match-room:${code}`;
    await client.join(socketRoom);
    if (!this.matchRoomSocketPresence.has(code)) {
      this.matchRoomSocketPresence.set(code, new Map());
    }
    const byUser = this.matchRoomSocketPresence.get(code)!;
    byUser.set(userId, (byUser.get(userId) ?? 0) + 1);
    this.logger.debug(`User ${userId} joined socket room ${socketRoom}`);
    return { event: 'room:joined', data: { roomCode: code } };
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
    const code = this.normalizeMatchRoomCode(data.roomCode);
    const socketRoom = `match-room:${code}`;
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
    const userId = (client as AuthenticatedSocket).user.id;
    const code = this.normalizeMatchRoomCode(data.roomCode);
    const socketRoom = `match-room:${code}`;
    await client.leave(socketRoom);
    const byUser = this.matchRoomSocketPresence.get(code);
    if (byUser) {
      const n = (byUser.get(userId) ?? 0) - 1;
      if (n <= 0) {
        byUser.delete(userId);
      } else {
        byUser.set(userId, n);
      }
      if (byUser.size === 0) {
        this.matchRoomSocketPresence.delete(code);
      }
    }
    return { event: 'room:left', data: { roomCode: code } };
  }

  emitToRoom(roomCode: string, event: string, data: Record<string, unknown>) {
    const code = this.normalizeMatchRoomCode(roomCode);
    this.server.to(`match-room:${code}`).emit(event, data);
  }

  /** Broadcast a new private match-room chat message to everyone in the room (both players + any admins present). */
  broadcastChatMessage(roomCode: string, payload: Record<string, unknown>) {
    this.emitToRoom(roomCode, 'room:chat', payload);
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

  /**
   * True if the user has at least one connection in the Socket.IO room for this code.
   * Prefer `fetchSockets()` + `socket.data.userId` (authoritative for Socket.IO membership).
   * If sockets exist but none carry `userId` (legacy connections), fall back to the ref map.
   * If the room is empty in the adapter, returns false even if the map is stale.
   */
  async isUserInMatchSocketRoom(
    userId: string,
    roomCode: string,
  ): Promise<boolean> {
    const code = this.normalizeMatchRoomCode(roomCode);
    const roomName = `match-room:${code}`;
    try {
      const remoteSockets = await this.server.in(roomName).fetchSockets();
      if (remoteSockets.length === 0) {
        return false;
      }
      const anyUserId =
        remoteSockets.some(
          (s) => !!(s.data as { userId?: string })?.userId,
        );
      if (anyUserId) {
        return remoteSockets.some(
          (s) => (s.data as { userId?: string })?.userId === userId,
        );
      }
    } catch (e) {
      this.logger.warn(
        `isUserInMatchSocketRoom fetchSockets: ${(e as Error).message}`,
      );
    }
    return (this.matchRoomSocketPresence.get(code)?.get(userId) ?? 0) > 0;
  }

  broadcastToScoresFeed(event: string, data: Record<string, unknown>) {
    this.server.to('scores-feed').emit(event, data);
  }
}
