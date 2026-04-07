import { Injectable } from '@nestjs/common';
import {
  DisputeStatus,
  LeagueStatus,
  PaymentStatus,
  Prisma,
  RegistrationStatus,
  ReviewDecision,
  SupportConversationStatus,
  UserRole,
  VerificationStatus,
  WithdrawalStatus,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';

const refundsDueWhere: Prisma.LeagueRegistrationWhereInput = {
  AND: [
    {
      payment: {
        status: PaymentStatus.SUCCEEDED,
        amountCents: { gt: 0 },
      },
    },
    {
      OR: [
        { status: RegistrationStatus.WITHDRAWN },
        {
          status: { in: [RegistrationStatus.PENDING, RegistrationStatus.APPROVED] },
          league: { status: LeagueStatus.CANCELLED },
        },
      ],
    },
  ],
};

export interface AdminActionQueuePayload {
  skillVerificationPending: number;
  matchReviewPending: number;
  disputesOpen: number;
  registrationsPending: number;
  withdrawalsPending: number;
  refundsDue: number;
  supportAwaitingReply: number;
  total: number;
}

@Injectable()
export class AdminActionQueueService {
  constructor(private readonly prisma: PrismaService) {}

  async getActionQueue(): Promise<AdminActionQueuePayload> {
    const [
      skillVerificationPending,
      matchReviewPending,
      disputesOpen,
      registrationsPending,
      withdrawalsPending,
      refundsDue,
      openSupportConversations,
    ] = await Promise.all([
      this.prisma.skillVerification.count({
        where: { status: VerificationStatus.PENDING },
      }),
      this.prisma.matchReview.count({
        where: { decision: ReviewDecision.PENDING },
      }),
      this.prisma.matchDispute.count({
        where: { status: DisputeStatus.PENDING },
      }),
      this.prisma.leagueRegistration.count({
        where: { status: RegistrationStatus.PENDING },
      }),
      this.prisma.withdrawalRequest.count({
        where: { status: WithdrawalStatus.PENDING },
      }),
      this.prisma.leagueRegistration.count({ where: refundsDueWhere }),
      this.prisma.supportConversation.findMany({
        where: { status: SupportConversationStatus.OPEN },
        select: {
          messages: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: { sender: { select: { role: true } } },
          },
        },
      }),
    ]);

    const supportAwaitingReply = openSupportConversations.filter(
      (c) => c.messages[0]?.sender.role === UserRole.USER,
    ).length;

    const buckets = [
      skillVerificationPending,
      matchReviewPending,
      disputesOpen,
      registrationsPending,
      withdrawalsPending,
      refundsDue,
      supportAwaitingReply,
    ];
    const total = buckets.reduce((sum, n) => sum + n, 0);

    return {
      skillVerificationPending,
      matchReviewPending,
      disputesOpen,
      registrationsPending,
      withdrawalsPending,
      refundsDue,
      supportAwaitingReply,
      total,
    };
  }
}
