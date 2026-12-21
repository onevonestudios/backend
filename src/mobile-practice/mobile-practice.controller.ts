import {
  BadRequestException,
  Body,
  CanActivate,
  ConflictException,
  Controller,
  ExecutionContext,
  ForbiddenException,
  Get,
  Header,
  NotFoundException,
  Param,
  Post,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { UserRole } from '@prisma/client';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Permission } from '../common/permissions/permission.enum';
import { response } from '../common/utils/response.util';
import { PrismaService } from '../database/prisma.service';
import {
  cohort,
  MobilePracticeService,
  requireParticipant,
} from './mobile-practice.service';
import {
  CHUNK_LIMIT,
  MobilePracticeStorageService,
} from './mobile-practice-storage.service';

type Actor = { id: string };

// Reject users outside the pilot before buffering any multipart data.
class PracticeUploadGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    requireParticipant(
      context.switchToHttp().getRequest<{ user: Actor }>().user.id,
    );
    return true;
  }
}

@Controller('fc-mobile/practice')
@UseGuards(JwtAuthGuard)
export class MobilePracticeController {
  constructor(
    private readonly practice: MobilePracticeService,
    private readonly storage: MobilePracticeStorageService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async status(@CurrentUser() user: Actor) {
    return response(await this.practice.status(user.id), 'Practice status');
  }

  @Post()
  async action(@CurrentUser() user: Actor, @Body() body: unknown) {
    return response(await this.practice.act(user.id, body), 'Practice updated');
  }

  @Post(':sessionId/chunks')
  @UseGuards(PracticeUploadGuard)
  @Throttle({ default: { limit: 160, ttl: 60000 } })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: CHUNK_LIMIT + 1,
        files: 1,
        fields: 3,
        fieldSize: 128,
      },
    }),
  )
  async chunk(
    @CurrentUser() user: Actor,
    @Param('sessionId') id: string,
    @Body() body: unknown,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return response(
      await this.storage.upload(user.id, id, body, file),
      'Recording chunk received',
    );
  }
}

function reviewScope(user: string) {
  if (!cohort(process.env.FC_MOBILE_PRACTICE_REVIEWER_IDS ?? '').includes(user))
    throw new ForbiddenException();
  return {
    playerAId: { not: user },
    playerBId: { not: user },
    submittedAt: { not: null },
    expiresAt: { gt: new Date() },
    consentA: true,
    consentB: true,
  };
}

const label = z.strictObject({
  verdict: z.enum(['APPROVE', 'FRAUD', 'INCONCLUSIVE']),
});

@Controller('fc-mobile/practice/reviews')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@RequirePermissions(Permission.VIEW_FC_MOBILE)
export class MobilePracticeReviewController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: MobilePracticeStorageService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async pending(@CurrentUser() user: Actor) {
    const sessions = await this.prisma.mobilePracticeSession.findMany({
      where: {
        ...reviewScope(user.id),
        labels: { none: { reviewerId: user.id } },
      },
      select: {
        id: true,
        challenge: true,
        nameA: true,
        nameB: true,
        expiresAt: true,
      },
      orderBy: { submittedAt: 'asc' },
      take: 50,
    });
    return response(sessions, 'Unlabelled practice recordings');
  }

  @Get(':id/video')
  async video(
    @CurrentUser() user: Actor,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const session = await this.prisma.mobilePracticeSession.findFirst({
      where: { ...reviewScope(user.id), id },
      select: { id: true },
    });
    if (!session) throw new NotFoundException();
    const path = await this.storage.getVideoPath(session.id);
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Type': 'video/mp4',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    res.sendFile(path, {
      dotfiles: 'allow',
      cacheControl: false,
      lastModified: false,
    });
  }

  @Post(':id/label')
  async submit(
    @CurrentUser() user: Actor,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const where = { ...reviewScope(user.id), id };
    const parsed = label.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid verdict');
    const session = await this.prisma.mobilePracticeSession.findFirst({
      where,
      select: { id: true },
    });
    if (!session) throw new NotFoundException();
    const saved = await this.prisma.mobilePracticeLabel.createMany({
      data: [
        { sessionId: id, reviewerId: user.id, verdict: parsed.data.verdict },
      ],
      skipDuplicates: true,
    });
    if (!saved.count) throw new ConflictException('Label already sealed');
    return response({ sealed: true }, 'Independent label recorded');
  }

  @Get(':id/comparison')
  @Header('Cache-Control', 'private, no-store')
  async compare(@CurrentUser() user: Actor, @Param('id') id: string) {
    const session = await this.prisma.mobilePracticeSession.findFirst({
      where: {
        ...reviewScope(user.id),
        id,
        labels: { some: { reviewerId: user.id } },
      },
      select: {
        labels: { select: { verdict: true } },
        analysis: true,
        duplicate: true,
        reportA: true,
        reportB: true,
      },
    });
    if (!session || session.labels.length < 2) throw new NotFoundException();
    return response(session, 'Practice comparison');
  }
}
