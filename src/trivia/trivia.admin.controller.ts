import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TriviaPack, UserRole } from '@prisma/client';
import { z } from 'zod';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { TriviaService } from './trivia.service';
import { TriviaQuestionGenerator } from './trivia-question-generator.service';
import { response } from '../common/utils/response.util';

const questionSchema = z.object({
  pack: z.enum(['OPEN', 'FC']),
  stem: z.string().min(8).max(280),
  options: z.tuple([z.string().min(1).max(80), z.string().min(1).max(80), z.string().min(1).max(80), z.string().min(1).max(80)]),
  correctIndex: z.number().int().min(0).max(3),
  explanation: z.string().max(280).optional(),
  difficulty: z.number().int().min(1).max(5).optional(),
});

const questionPatchSchema = questionSchema.partial().omit({ pack: true }).extend({
  active: z.boolean().optional(),
  options: z
    .tuple([z.string().min(1).max(80), z.string().min(1).max(80), z.string().min(1).max(80), z.string().min(1).max(80)])
    .optional(),
});

const scheduleSchema = z.object({
  vasSeasonId: z.string().min(1),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  questionIds: z.array(z.string().min(1)).min(1).max(7),
});

@ApiTags('Trivia Admin')
@Controller('trivia/admin')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@RequirePermissions(Permission.MANAGE_TRIVIA)
@ApiBearerAuth('JWT-auth')
export class TriviaAdminController {
  constructor(
    private readonly trivia: TriviaService,
    private readonly generator: TriviaQuestionGenerator,
  ) {}

  @Post('generate')
  @ApiOperation({ summary: 'Generate today’s question batch with OpenRouter' })
  async generate() {
    const data = await this.generator.generateForDay(new Date(), { force: true });
    if (data.skipped) {
      throw new BadRequestException('OPENROUTER_API_KEY is not set');
    }
    return response(data, 'Questions generated');
  }

  @Get('questions')
  @ApiOperation({ summary: 'List question bank' })
  async questions(@Query('pack') pack?: string) {
    const parsed = pack ? z.enum(['OPEN', 'FC']).parse(pack) : undefined;
    return response(await this.trivia.listQuestions(parsed as TriviaPack | undefined), 'Questions retrieved');
  }

  @Post('questions')
  @ApiOperation({ summary: 'Create a trivia question' })
  async createQuestion(@Body() body: unknown) {
    const dto = questionSchema.parse(body);
    const data = await this.trivia.createQuestion({
      ...dto,
      pack: dto.pack as TriviaPack,
      options: [...dto.options],
    });
    return response(data, 'Question created');
  }

  @Patch('questions/:id')
  @ApiOperation({ summary: 'Update a trivia question' })
  async updateQuestion(@Param('id') id: string, @Body() body: unknown) {
    const dto = questionPatchSchema.parse(body);
    const data = await this.trivia.updateQuestion(id, {
      ...dto,
      options: dto.options ? [...dto.options] : undefined,
    });
    return response(data, 'Question updated');
  }

  @Post('schedule')
  @ApiOperation({ summary: 'Assign questions to a WAT date' })
  async schedule(@Body() body: unknown) {
    const dto = scheduleSchema.parse(body);
    const data = await this.trivia.scheduleRound(dto.vasSeasonId, dto.day, dto.questionIds);
    return response(data, 'Round scheduled');
  }

  @Post('rounds/:id/freeze')
  @ApiOperation({ summary: 'Freeze a daily round' })
  async freeze(@Param('id') id: string) {
    return response(await this.trivia.freezeRound(id), 'Round frozen');
  }

  @Post('seasons/:id/complete')
  @ApiOperation({ summary: 'Pay open-quiz top-3 from escrow and close the season' })
  async complete(@Param('id') id: string) {
    return response(await this.trivia.completeOpenSeason(id), 'Season completed');
  }

  @Post('seasons/:id/knockout')
  @ApiOperation({ summary: 'Seed FC trivia knockout from qualification table' })
  async seed(@Param('id') id: string, @Body() body: unknown) {
    const dto = z.object({ fieldSize: z.number().int().min(2).max(16).optional() }).parse(body ?? {});
    return response(await this.trivia.seedKnockout(id, dto.fieldSize ?? 16), 'Knockout seeded');
  }

  @Post('matches/:id/resolve')
  @ApiOperation({ summary: 'Resolve a knockout match if the window has closed' })
  async resolve(@Param('id') id: string) {
    return response(await this.trivia.maybeResolveMatch(id), 'Match resolved');
  }

  @Get('abuse')
  @ApiOperation({ summary: 'Abuse flags (perfect seasons, shared MSISDN)' })
  async abuse(@Query('resolved') resolved?: string) {
    const flag = resolved === undefined ? undefined : resolved === 'true';
    return response(await this.trivia.listAbuseFlags(flag), 'Flags retrieved');
  }

  @Post('abuse/:id/resolve')
  @ApiOperation({ summary: 'Mark an abuse flag reviewed' })
  async resolveFlag(@Param('id') id: string) {
    return response(await this.trivia.resolveAbuseFlag(id), 'Flag resolved');
  }
}
