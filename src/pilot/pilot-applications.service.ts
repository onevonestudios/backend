import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Platform, Prisma, SkillTier } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { EmailService } from '../common/email/email.service';
import { CreatePilotApplicationDto, PilotPlatformInput, PilotSkillInput } from './dto/create-pilot-application.dto';
import { getPilotCountryNamesSorted } from './pilot-country-list';
import type { PilotApplicationsAdminListParams } from './dto/list-pilot-applications-admin.query';

@Injectable()
export class PilotApplicationsService {
  private readonly logger = new Logger(PilotApplicationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
  ) {}

  async findAllForAdmin(params: PilotApplicationsAdminListParams) {
    const { page, limit, search, country, platform, skillLevel } = params;

    const where: Prisma.PilotApplicationWhereInput = {};
    if (search) {
      where.OR = [
        { fullName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { gamertag: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (country) where.country = country;
    if (platform) where.platform = platform;
    if (skillLevel) where.skillLevel = skillLevel;

    const total = await this.prisma.pilotApplication.count({ where });
    const rows = await this.prisma.pilotApplication.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    });

    const items = rows.map((row) => ({
      id: row.id,
      fullName: row.fullName,
      email: row.email,
      platform: PilotApplicationsService.platformToApi(row.platform),
      preferredVersion: row.preferredVersion,
      skillLevel: row.skillLevel.toString().toLowerCase(),
      gamertag: row.gamertag,
      country: row.country,
      excitementNote: row.excitementNote,
      agreedToTerms: row.agreedToTerms,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));

    const totalPages = Math.max(1, Math.ceil(total / limit));

    return {
      items,
      total,
      page,
      limit,
      totalPages,
    };
  }

  private static platformToApi(p: Platform): string {
    const m: Record<Platform, string> = {
      [Platform.PS5]: 'ps5',
      [Platform.XBOX]: 'xbox',
      [Platform.PC]: 'pc',
      [Platform.ANDROID]: 'android',
      [Platform.IOS]: 'ios',
      [Platform.MOBILE]: 'mobile',
    };
    return m[p] ?? String(p).toLowerCase();
  }

  getMeta() {
    return {
      countries: getPilotCountryNamesSorted(),
      platforms: [
        { value: 'ps5', label: 'PlayStation 5' },
        { value: 'xbox', label: 'Xbox Series X/S' },
        { value: 'pc', label: 'PC' },
        { value: 'android', label: 'Android' },
        { value: 'ios', label: 'iOS' },
      ],
      skillLevels: [
        { value: 'beginner', label: 'Beginner' },
        { value: 'intermediate', label: 'Intermediate' },
        { value: 'advanced', label: 'Advanced' },
        { value: 'elite', label: 'Elite' },
      ],
    };
  }

  async create(dto: CreatePilotApplicationDto) {
    const country = dto.country.trim();

    if (!dto.agreedToTerms) {
      throw new BadRequestException('You must agree to the terms to apply.');
    }

    const platform = this.mapPlatform(dto.platform);
    const skillLevel = this.mapSkillLevel(dto.skillLevel);
    const emailNormalized = dto.email.trim().toLowerCase();

    try {
      const row = await this.prisma.pilotApplication.create({
        data: {
          fullName: dto.fullName.trim(),
          email: emailNormalized,
          platform,
          preferredVersion: dto.preferredVersion,
          skillLevel,
          gamertag: dto.gamertag.trim(),
          country,
          excitementNote: dto.excitementNote?.trim() || null,
          agreedToTerms: true,
        },
      });

      try {
        await this.emailService.sendPilotApplicationConfirmationEmail(emailNormalized, {
          fullName: row.fullName,
          platformLabel: this.platformLabel(row.platform),
          skillLevelLabel: this.skillLevelLabel(row.skillLevel),
          gamertag: row.gamertag,
          country: row.country,
          excitementNote: row.excitementNote,
        });
      } catch (err) {
        this.logger.error(
          `Pilot confirmation email failed for ${emailNormalized}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      return { id: row.id };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(
          'An application with this email address has already been submitted.',
        );
      }
      throw e;
    }
  }

  private mapPlatform(p: PilotPlatformInput): Platform {
    const m: Record<PilotPlatformInput, Platform> = {
      ps5: Platform.PS5,
      xbox: Platform.XBOX,
      pc: Platform.PC,
    };
    return m[p];
  }

  private mapSkillLevel(s: PilotSkillInput): SkillTier {
    const m: Record<PilotSkillInput, SkillTier> = {
      beginner: SkillTier.BEGINNER,
      intermediate: SkillTier.INTERMEDIATE,
      advanced: SkillTier.ADVANCED,
      elite: SkillTier.ELITE,
    };
    return m[s];
  }

  private platformLabel(p: Platform): string {
    switch (p) {
      case Platform.PS5:
        return 'PlayStation 5';
      case Platform.XBOX:
        return 'Xbox Series X/S';
      case Platform.PC:
        return 'PC';
      default:
        return p;
    }
  }

  private skillLevelLabel(s: SkillTier): string {
    switch (s) {
      case SkillTier.BEGINNER:
        return 'Beginner';
      case SkillTier.INTERMEDIATE:
        return 'Intermediate';
      case SkillTier.ADVANCED:
        return 'Advanced';
      case SkillTier.ELITE:
        return 'Elite';
      default:
        return s;
    }
  }
}
