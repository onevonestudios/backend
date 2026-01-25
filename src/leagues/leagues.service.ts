import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { SkillVerificationService } from '../skill-verification/skill-verification.service';
import { CreateLeagueDto } from './dto/create-league.dto';
import { RegisterLeagueDto } from './dto/register-league.dto';
import { LeagueStatus, RegistrationStatus, SeasonStatus } from '@prisma/client';

@Injectable()
export class LeaguesService {
  constructor(
    private prisma: PrismaService,
    private skillVerificationService: SkillVerificationService,
  ) {}

  /**
   * Get season name based on date (format: Q1 - 2026)
   */
  private getSeasonName(date: Date): string {
    const month = date.getMonth() + 1; // getMonth() returns 0-11
    const year = date.getFullYear();
    
    // Determine quarter based on month
    let quarter: number;
    if (month >= 1 && month <= 3) {
      quarter = 1;
    } else if (month >= 4 && month <= 6) {
      quarter = 2;
    } else if (month >= 7 && month <= 9) {
      quarter = 3;
    } else {
      quarter = 4;
    }
    
    return `Q${quarter} - ${year}`;
  }

  async createLeague(createLeagueDto: CreateLeagueDto) {
    const { seasonStartDate, seasonEndDate, ...leagueData } = createLeagueDto;

    if (new Date(seasonStartDate) >= new Date(seasonEndDate)) {
      throw new BadRequestException('Season end date must be after start date');
    }

    const league = await this.prisma.league.create({
      data: {
        ...leagueData,
        seasonStartDate: new Date(seasonStartDate),
        seasonEndDate: new Date(seasonEndDate),
        status: LeagueStatus.DRAFT,
        seasons: {
          create: {
            name: this.getSeasonName(new Date(seasonStartDate)),
            startDate: new Date(seasonStartDate),
            endDate: new Date(seasonEndDate),
            status: SeasonStatus.UPCOMING,
          },
        },
      },
      include: {
        seasons: true,
      },
    });

    return league;
  }

  async getAllLeagues(
    tier?: string,
    platform?: string,
    gameVersion?: string,
    status?: string,
    page: number = 1,
    limit: number = 6,
  ) {
    const where: any = {};

    if (tier) where.tiers = { has: tier };
    if (platform) where.platform = platform;
    if (gameVersion) where.gameVersion = gameVersion;
    if (status) where.status = status;

    const skip = (page - 1) * limit;

    const [leagues, total] = await Promise.all([
      this.prisma.league.findMany({
        where,
        include: {
          division: true,
          registrations: {
            where: {
              status: RegistrationStatus.APPROVED,
            },
            select: {
              id: true,
              userId: true,
              status: true,
            },
          },
          seasons: {
            orderBy: {
              startDate: 'desc',
            },
            take: 1,
          },
        },
        orderBy: [
          // { name: 'asc' },
          { createdAt: 'asc' },
        ],
        skip,
        take: limit,
      }),
      this.prisma.league.count({ where }),
    ]);

    const data = leagues.map((league) => ({
      ...league,
      currentPlayerCount: league.registrations.length,
      spotsAvailable: league.maxPlayers - league.registrations.length,
    }));

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        hasMore: page * limit < total,
      },
    };
  }

  async getLeagueById(leagueId: string) {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      include: {
        division: true,
        registrations: {
          include: {
            user: {
              include: {
                profile: true,
                gamingPlatformLinks: true,
                skillVerifications: {
                  where: {
                    status: 'APPROVED',
                  },
                  orderBy: {
                    reviewedAt: 'desc',
                  },
                  take: 1,
                },
              },
            },
          },
        },
        seasons: {
          orderBy: {
            startDate: 'desc',
          },
        },
        matches: {
          include: {
            player1: {
              include: {
                profile: true,
              },
            },
            player2: {
              include: {
                profile: true,
              },
            },
          },
        },
      },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    return {
      ...league,
      currentPlayerCount: league.registrations.filter(
        (r) => r.status === RegistrationStatus.APPROVED,
      ).length,
      spotsAvailable:
        league.maxPlayers -
        league.registrations.filter((r) => r.status === RegistrationStatus.APPROVED).length,
    };
  }

  async registerForLeague(userId: string, registerLeagueDto: RegisterLeagueDto) {
    const { leagueId } = registerLeagueDto;

    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
      include: {
        registrations: {
          where: {
            status: RegistrationStatus.APPROVED,
          },
        },
      },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    if (league.status !== LeagueStatus.REGISTRATION_OPEN) {
      throw new BadRequestException('League registration is not open');
    }

    // Check if already registered
    const existingRegistration = await this.prisma.leagueRegistration.findUnique({
      where: {
        leagueId_userId: {
          leagueId,
          userId,
        },
      },
    });

    if (existingRegistration) {
      throw new ConflictException('You are already registered for this league');
    }

    // Check if league is full
    if (league.registrations.length >= league.maxPlayers) {
      throw new BadRequestException('League is full');
    }

    // Check eligibility: skill tier, platform, game version
    const userSkillTier = await this.skillVerificationService.getUserSkillTier(
      userId,
      league.gameVersion,
    );

    if (!userSkillTier || !league.tiers.includes(userSkillTier)) {
      throw new BadRequestException(
        `Your skill tier (${userSkillTier || 'not verified'}) does not qualify you to join the league. Consider joining a lower league for better gaming experience.`,
      );
    }

    // Check platform link (only if league has a specific platform requirement)
    if (league.platform) {
      const platformLink = await this.prisma.gamingPlatformLink.findFirst({
        where: {
          userId,
          platform: league.platform,
          gameVersion: league.gameVersion,
        },
      });

      if (!platformLink) {
        throw new BadRequestException(
          `You must link your ${league.platform} account for ${league.gameVersion} before registering`,
        );
      }
    }

    const registration = await this.prisma.leagueRegistration.create({
      data: {
        leagueId,
        userId,
        status: RegistrationStatus.PENDING,
      },
      include: {
        user: {
          include: {
            profile: true,
          },
        },
        league: true,
      },
    });

    // Auto-approve if league allows (for now, all registrations are pending admin approval)
    // TODO: Add auto-approval logic based on league settings

    return registration;
  }

  async approveRegistration(registrationId: string) {
    const registration = await this.prisma.leagueRegistration.findUnique({
      where: { id: registrationId },
      include: {
        league: true,
      },
    });

    if (!registration) {
      throw new NotFoundException('Registration not found');
    }

    if (registration.status !== RegistrationStatus.PENDING) {
      throw new BadRequestException('Registration has already been processed');
    }

    // Check if league is full
    const approvedCount = await this.prisma.leagueRegistration.count({
      where: {
        leagueId: registration.leagueId,
        status: RegistrationStatus.APPROVED,
      },
    });

    if (approvedCount >= registration.league.maxPlayers) {
      throw new BadRequestException('League is full');
    }

    const updated = await this.prisma.leagueRegistration.update({
      where: { id: registrationId },
      data: {
        status: RegistrationStatus.APPROVED,
        approvedAt: new Date(),
      },
      include: {
        user: {
          include: {
            profile: true,
          },
        },
        league: true,
      },
    });

    return updated;
  }

  async rejectRegistration(registrationId: string) {
    const registration = await this.prisma.leagueRegistration.findUnique({
      where: { id: registrationId },
    });

    if (!registration) {
      throw new NotFoundException('Registration not found');
    }

    const updated = await this.prisma.leagueRegistration.update({
      where: { id: registrationId },
      data: {
        status: RegistrationStatus.REJECTED,
      },
    });

    return updated;
  }

  async updateLeagueStatus(leagueId: string, status: LeagueStatus) {
    const league = await this.prisma.league.findUnique({
      where: { id: leagueId },
    });

    if (!league) {
      throw new NotFoundException('League not found');
    }

    const updated = await this.prisma.league.update({
      where: { id: leagueId },
      data: { status },
    });

    return updated;
  }
}

