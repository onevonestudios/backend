import { createHmac, timingSafeEqual } from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  CoinCompetitionType,
  Prisma,
  TriviaAbuseKind,
  TriviaChannel,
  TriviaMatch,
  TriviaDayPassSource,
  TriviaKnockoutStatus,
  TriviaMatchRound,
  TriviaMatchStatus,
  TriviaPack,
  VasSeasonStatus,
  VasSubscriptionStatus,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { CoinService } from '../coins/coin.service';
import { VasService } from '../vas/vas.service';
import { ConfigService } from '../config/config.service';
import {
  QUESTIONS_PER_FC_ROUND,
  QUESTIONS_PER_KNOCKOUT,
  QUESTIONS_PER_OPEN_ROUND,
  TriviaAnswerSlot,
  buildAnswerSlots,
  compareStandings,
  displayOptions,
  formatQuestionSms,
  freezeDeadlineUtc,
  gradeDisplayChoice,
  helpText,
  isInKnockoutWindow,
  knockoutWindowForDay,
  normalizeMsisdn,
  openQuizPrizes,
  parseSmsCommand,
  parseStoredSmsReplies,
  pickRandomQuestionIds,
  r16Pairings,
  watWeekBounds,
  scoreSlots,
  splitSms,
  utcDateFromKey,
  watCalendarKey,
  watDayUtc,
} from './trivia.helpers';

const OPEN_PACK = TriviaPack.OPEN;
const FC_PACK = TriviaPack.FC;

type QuestionRow = {
  id: string;
  stem: string;
  options: unknown;
  correctIndex: number;
  explanation: string | null;
  pack: TriviaPack;
};

@Injectable()
export class TriviaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly coins: CoinService,
    private readonly vas: VasService,
    private readonly config: ConfigService,
  ) {}

  listPublicSeasons() {
    return this.prisma.vasSeason.findMany({
      where: { status: { in: [VasSeasonStatus.OPEN, VasSeasonStatus.COMPLETED] } },
      orderBy: { startDate: 'desc' },
      select: {
        id: true,
        name: true,
        pack: true,
        dailyEntryCoins: true,
        grandPrizeCoins: true,
        prizeFirstCoins: true,
        prizeSecondCoins: true,
        prizeThirdCoins: true,
        qualifierDays: true,
        startDate: true,
        endDate: true,
        status: true,
      },
    });
  }

  async today(userId: string, pack: TriviaPack, now = new Date(), opts?: { phonePlay?: boolean }) {
    const season = await this.requireOpenSeason(pack, now);
    await this.assertPackAccess(userId, pack);
    const day = watDayUtc(now);
    const pass = await this.findPass(userId, season.id, day);
    const balanceCoins = await this.coins.getUserBalance(userId);
    const standing = await this.prisma.triviaSeasonStanding.findUnique({
      where: { userId_vasSeasonId: { userId, vasSeasonId: season.id } },
    });
    const feeNaira = season.dailyEntryCoins;
    const billing = {
      feeCoins: season.dailyEntryCoins,
      feeNaira,
      balanceCoins,
      dayCounts: Boolean(pass),
      qualifiedToday: Boolean(pass),
      seasonPoints: standing?.points ?? 0,
      qualifiedDays: standing?.qualifiedDays ?? 0,
    };
    if (!pass && !opts?.phonePlay) {
      return {
        season: this.publicSeason(season),
        billing,
        unlocked: false,
        attempt: null,
        question: null,
      };
    }
    const round = await this.getOrCreateRound(season, day, now);
    const questions = await this.loadQuestions(round.questionIds);
    const attempt = await this.getOrCreateDailyAttempt(userId, season.id, round, TriviaChannel.APP);
    return this.presentAttempt(season, billing, attempt, questions, round.questionIds.length);
  }

  async unlockToday(
    userId: string,
    pack: TriviaPack,
    channel: TriviaChannel,
    now = new Date(),
    opts?: { allowWallet?: boolean; phonePlay?: boolean },
  ) {
    const season = await this.requireOpenSeason(pack, now);
    await this.assertPackAccess(userId, pack);
    const day = watDayUtc(now);
    const alreadyPaid = await this.findPass(userId, season.id, day);
    await this.ensureDayPass(userId, season, day, channel, opts);
    if (!alreadyPaid) {
      await this.countFinishedRound(userId, season.id, day);
    }
    return this.today(userId, pack, now, { phonePlay: opts?.phonePlay });
  }

  async startPhonePlay(phone: string, now = new Date()) {
    const msisdn = normalizeMsisdn(phone);
    if (msisdn.length < 11) {
      throw new BadRequestException('Enter a valid phone number');
    }
    await this.requireOpenSeason(OPEN_PACK, now);
    const player = await this.resolveSmsUser(msisdn, true);
    const play = await this.today(player.id, OPEN_PACK, now, { phonePlay: true });
    return {
      token: this.signPlayToken(player.id, now.getTime() + 36 * 60 * 60 * 1000),
      phone: this.formatLocalPhone(msisdn),
      play,
    };
  }

  async phoneToday(token: string, now = new Date()) {
    return this.today(this.playUserId(token, now), OPEN_PACK, now, { phonePlay: true });
  }

  async phoneAnswer(token: string, displayIndex: number, now = new Date()) {
    return this.lockAnswer(
      this.playUserId(token, now),
      { pack: OPEN_PACK, displayIndex, channel: TriviaChannel.APP, phonePlay: true },
      now,
    );
  }

  async phoneUnlock(token: string, now = new Date()) {
    const userId = this.playUserId(token, now);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { password: true, email: true },
    });
    const guest = !user?.password && !user?.email;
    return this.unlockToday(userId, OPEN_PACK, TriviaChannel.APP, now, {
      allowWallet: guest,
      phonePlay: true,
    });
  }

  async lockAnswer(
    userId: string,
    params: {
      pack?: TriviaPack;
      displayIndex: number;
      knockoutMatchId?: string;
      channel?: TriviaChannel;
      phonePlay?: boolean;
    },
    now = new Date(),
  ) {
    if (params.displayIndex < 0 || params.displayIndex > 3) {
      throw new BadRequestException('Answer must be A–D (0–3)');
    }
    if (params.knockoutMatchId) {
      return this.lockKnockoutAnswer(userId, params.knockoutMatchId, params.displayIndex, params.channel ?? TriviaChannel.APP, now);
    }
    const pack = params.pack ?? OPEN_PACK;
    const season = await this.requireOpenSeason(pack, now);
    const day = watDayUtc(now);
    const pass = await this.findPass(userId, season.id, day);
    if (!pass && !params.phonePlay) {
      throw new BadRequestException('Pay today’s entry before playing');
    }
    const round = await this.getOrCreateRound(season, day, now);
    const attempt = await this.getOrCreateDailyAttempt(
      userId,
      season.id,
      round,
      params.channel ?? TriviaChannel.APP,
    );
    if (attempt.completedAt) {
      throw new BadRequestException('Today’s round is already complete');
    }
    const questions = await this.loadQuestions(round.questionIds);
    const updated = await this.lockSlot(attempt, questions, params.displayIndex, now);
    if (updated.completedAt && pass) {
      await this.applyStanding(userId, season.id, updated, questions.length);
    }
    const billing = await this.billingSnapshot(userId, season, day);
    return this.presentAttempt(season, billing, updated, questions, round.questionIds.length);
  }

  async leaderboard(seasonId: string, take = 50) {
    const season = await this.prisma.vasSeason.findUnique({ where: { id: seasonId } });
    if (!season) throw new NotFoundException('Season not found');
    const rows = await this.prisma.triviaSeasonStanding.findMany({
      where: { vasSeasonId: seasonId },
      include: { user: { select: { id: true, firstName: true, profile: { select: { displayName: true } } } } },
    });
    rows.sort(compareStandings);
    return rows.slice(0, take).map((row, i) => ({
      rank: i + 1,
      userId: row.userId,
      displayName: row.user.profile?.displayName || row.user.firstName || 'Player',
      points: row.points,
      wrongCount: row.wrongCount,
      qualifiedDays: row.qualifiedDays,
    }));
  }

  async myStanding(userId: string, pack: TriviaPack, now = new Date()) {
    const season = await this.findSeason(pack, now);
    if (!season) return null;
    const standing = await this.prisma.triviaSeasonStanding.findUnique({
      where: { userId_vasSeasonId: { userId, vasSeasonId: season.id } },
    });
    return { season: this.publicSeason(season), standing };
  }

  async handleSms(params: { secret: string; msisdn: string; text: string }, now = new Date()) {
    const expected = this.config.get('VAS_AGGREGATOR_SECRET');
    if (expected && params.secret !== expected) {
      throw new UnauthorizedException('Invalid aggregator secret');
    }
    const msisdn = normalizeMsisdn(params.msisdn);
    const text = params.text.trim();
    const inbound = parseSmsCommand(text);
    const existing = await this.prisma.triviaSmsSession.findUnique({ where: { msisdn } });
    const stored = parseStoredSmsReplies(existing?.lastReplies);
    if (
      inbound.type === 'ANSWER' &&
      existing?.lastText &&
      existing.lastText === text &&
      stored &&
      now.getTime() - Date.parse(stored.at) < 120_000
    ) {
      return { replies: stored.replies, command: inbound.type };
    }
    const command = inbound;
    const replies = (await this.dispatchSms(msisdn, command, now)).flatMap((r) => splitSms(r));
    const session = await this.prisma.triviaSmsSession.findUnique({ where: { msisdn } });
    if (session) {
      await this.prisma.triviaSmsSession.update({
        where: { msisdn },
        data: {
          lastText: text,
          lastReplies: { replies, at: now.toISOString() } as Prisma.InputJsonValue,
        },
      });
    }
    return { replies, command: command.type };
  }

  async completeOpenSeason(seasonId: string) {
    const season = await this.prisma.vasSeason.findUnique({ where: { id: seasonId } });
    if (!season) throw new NotFoundException('Season not found');
    if (season.pack !== OPEN_PACK) {
      throw new BadRequestException('Use the FC knockout flow for this season');
    }
    if (season.status === VasSeasonStatus.COMPLETED) {
      throw new BadRequestException('Season already completed');
    }
    const rows = await this.prisma.triviaSeasonStanding.findMany({ where: { vasSeasonId: seasonId } });
    rows.sort(compareStandings);
    const prizes = openQuizPrizes(season);
    const paid: Array<{ userId: string; rank: number; coins: number }> = [];
    const competition = { competitionType: CoinCompetitionType.VAS_SEASON, competitionId: seasonId };
    await this.coins.ensurePrizeCovered(competition, prizes.reduce((s, n) => s + n, 0));
    for (let i = 0; i < 3; i++) {
      const row = rows[i];
      const coins = prizes[i];
      if (!row || coins <= 0) continue;
      await this.coins.creditPrize(row.userId, coins, competition, {
        referenceType: 'TriviaOpenPrize',
        referenceId: `${seasonId}:${i + 1}`,
        metadata: { rank: i + 1 },
      });
      paid.push({ userId: row.userId, rank: i + 1, coins });
    }
    await this.coins.releaseSurplus(competition, {
      referenceType: 'TriviaOpenSeason',
      referenceId: seasonId,
    });
    await this.prisma.vasSeason.update({
      where: { id: seasonId },
      data: { status: VasSeasonStatus.COMPLETED },
    });
    return { paid, prizes };
  }

  async seedKnockout(seasonId: string, fieldSize = 16, now = new Date()) {
    const season = await this.prisma.vasSeason.findUnique({ where: { id: seasonId } });
    if (!season) throw new NotFoundException('Season not found');
    if (season.pack !== FC_PACK) {
      throw new BadRequestException('Knockout is only for the FC trivia pack');
    }
    const existing = await this.prisma.triviaKnockout.findUnique({ where: { vasSeasonId: seasonId } });
    if (existing) throw new BadRequestException('Knockout already seeded');
    const standings = await this.prisma.triviaSeasonStanding.findMany({
      where: { vasSeasonId: seasonId, qualifiedDays: { gte: season.qualifierDays } },
    });
    standings.sort(compareStandings);
    const seeds = standings.slice(0, fieldSize);
    if (seeds.length < 2) {
      throw new BadRequestException('Not enough qualified players to seed a knockout');
    }
    const questionPool = await this.prisma.triviaQuestion.findMany({
      where: { pack: FC_PACK, active: true },
      select: { id: true },
    });
    if (questionPool.length < QUESTIONS_PER_KNOCKOUT + 1) {
      throw new BadRequestException('Need at least 8 FC questions for knockout matches');
    }
    const day = watDayUtc(now);
    const window = knockoutWindowForDay(day);
    const shuffledIds = [...questionPool.map((q) => q.id)].sort();
    const pick = (offset: number, n: number) =>
      Array.from({ length: n }, (_, i) => shuffledIds[(offset + i) % shuffledIds.length]);

    const knockout = await this.prisma.triviaKnockout.create({
      data: {
        vasSeasonId: seasonId,
        fieldSize,
        status: TriviaKnockoutStatus.OPEN,
      },
    });

    const r16Pairs = r16Pairings(fieldSize);
    const r16Count = r16Pairs.length;
    const qfCount = r16Count / 2;
    const sfCount = qfCount / 2;
    const finals = await this.prisma.triviaMatch.create({
      data: {
        knockoutId: knockout.id,
        round: TriviaMatchRound.FINAL,
        matchOrder: 0,
        questionIds: pick(0, QUESTIONS_PER_KNOCKOUT),
        tiebreakerQuestionId: pick(QUESTIONS_PER_KNOCKOUT, 1)[0],
        windowStart: window.start,
        windowEnd: window.end,
      },
    });
    const semis: TriviaMatch[] = [];
    for (let i = 0; i < sfCount; i++) {
      semis.push(
        await this.prisma.triviaMatch.create({
          data: {
            knockoutId: knockout.id,
            round: TriviaMatchRound.SEMI_FINAL,
            matchOrder: i,
            questionIds: pick(i * 8, QUESTIONS_PER_KNOCKOUT),
            tiebreakerQuestionId: pick(i * 8 + QUESTIONS_PER_KNOCKOUT, 1)[0],
            windowStart: window.start,
            windowEnd: window.end,
            nextMatchId: finals.id,
            nextSlot: i,
          },
        }),
      );
    }
    const quarters: TriviaMatch[] = [];
    for (let i = 0; i < qfCount; i++) {
      quarters.push(
        await this.prisma.triviaMatch.create({
          data: {
            knockoutId: knockout.id,
            round: TriviaMatchRound.QUARTER_FINAL,
            matchOrder: i,
            questionIds: pick(i * 9, QUESTIONS_PER_KNOCKOUT),
            tiebreakerQuestionId: pick(i * 9 + QUESTIONS_PER_KNOCKOUT, 1)[0],
            windowStart: window.start,
            windowEnd: window.end,
            nextMatchId: semis[Math.floor(i / 2)].id,
            nextSlot: i % 2,
          },
        }),
      );
    }
    const r16: TriviaMatch[] = [];
    for (let i = 0; i < r16Count; i++) {
      const [s1, s2] = r16Pairs[i];
      const p1 = seeds[s1 - 1];
      const p2 = seeds[s2 - 1];
      r16.push(
        await this.prisma.triviaMatch.create({
          data: {
            knockoutId: knockout.id,
            round: TriviaMatchRound.ROUND_OF_16,
            matchOrder: i,
            player1Id: p1?.userId ?? null,
            player2Id: p2?.userId ?? null,
            player1Seed: p1 ? s1 : null,
            player2Seed: p2 ? s2 : null,
            questionIds: pick(i * 3, QUESTIONS_PER_KNOCKOUT),
            tiebreakerQuestionId: pick(i * 3 + QUESTIONS_PER_KNOCKOUT, 1)[0],
            windowStart: window.start,
            windowEnd: window.end,
            nextMatchId: quarters[Math.floor(i / 2)].id,
            nextSlot: i % 2,
            status: TriviaMatchStatus.IN_PLAY,
          },
        }),
      );
    }
    return { knockout, matches: { r16, quarters, semis, finals } };
  }

  async getKnockout(seasonId: string) {
    const knockout = await this.prisma.triviaKnockout.findUnique({
      where: { vasSeasonId: seasonId },
      include: {
        matches: {
          orderBy: [{ round: 'asc' }, { matchOrder: 'asc' }],
          include: {
            player1: { select: { id: true, firstName: true, profile: { select: { displayName: true } } } },
            player2: { select: { id: true, firstName: true, profile: { select: { displayName: true } } } },
            winner: { select: { id: true, firstName: true, profile: { select: { displayName: true } } } },
          },
        },
      },
    });
    if (!knockout) throw new NotFoundException('Knockout not found');
    return knockout;
  }

  async knockoutToday(userId: string, now = new Date()) {
    const match = await this.findOpenMatchForUser(userId, now);
    if (!match) {
      return { match: null, unlocked: false, question: null, attempt: null };
    }
    if (!isInKnockoutWindow(now, { start: match.windowStart, end: match.windowEnd })) {
      return {
        match: this.publicMatch(match),
        unlocked: false,
        window: { start: match.windowStart, end: match.windowEnd },
        question: null,
        attempt: null,
        message: 'Knockout questions open 18:00–23:59 WAT',
      };
    }
    const questionIds = this.matchQuestionIds(match);
    const questions = await this.loadQuestions(questionIds);
    const attempt = await this.getOrCreateKnockoutAttempt(userId, match, TriviaChannel.APP);
    return {
      match: this.publicMatch(match),
      unlocked: true,
      attempt: this.publicAttempt(attempt, questions.length),
      question: this.currentQuestionPayload(attempt, questions),
    };
  }

  async createQuestion(data: {
    pack: TriviaPack;
    stem: string;
    options: string[];
    correctIndex: number;
    explanation?: string;
    difficulty?: number;
  }) {
    this.assertQuestionShape(data.options, data.correctIndex);
    return this.prisma.triviaQuestion.create({
      data: {
        pack: data.pack,
        stem: data.stem,
        options: data.options,
        correctIndex: data.correctIndex,
        explanation: data.explanation,
        difficulty: data.difficulty ?? 1,
      },
    });
  }

  async updateQuestion(
    id: string,
    data: Partial<{
      stem: string;
      options: string[];
      correctIndex: number;
      explanation: string | null;
      difficulty: number;
      active: boolean;
    }>,
  ) {
    const existing = await this.prisma.triviaQuestion.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Question not found');
    if (data.options || data.correctIndex !== undefined) {
      const options = (data.options ?? existing.options) as string[];
      const correctIndex = data.correctIndex ?? existing.correctIndex;
      this.assertQuestionShape(options, correctIndex);
    }
    return this.prisma.triviaQuestion.update({ where: { id }, data });
  }

  listQuestions(pack?: TriviaPack) {
    return this.prisma.triviaQuestion.findMany({
      where: pack ? { pack } : undefined,
      orderBy: { createdAt: 'desc' },
    });
  }

  async scheduleRound(vasSeasonId: string, dayKey: string, questionIds: string[]) {
    const season = await this.prisma.vasSeason.findUnique({ where: { id: vasSeasonId } });
    if (!season) throw new NotFoundException('Season not found');
    const day = utcDateFromKey(dayKey);
    const questions = await this.prisma.triviaQuestion.findMany({
      where: { id: { in: questionIds } },
    });
    if (questions.length !== questionIds.length) {
      throw new BadRequestException('One or more questions were not found');
    }
    if (questions.some((q) => q.pack !== season.pack)) {
      throw new BadRequestException('Questions must match the season pack');
    }
    const other = await this.prisma.triviaRound.findMany({
      where: { day, vasSeasonId: { not: vasSeasonId } },
    });
    const usedElsewhere = new Set(other.flatMap((r) => r.questionIds));
    if (questionIds.some((id) => usedElsewhere.has(id))) {
      throw new BadRequestException('A question is already scheduled in the other pack that day');
    }
    const existing = await this.prisma.triviaRound.findUnique({
      where: { vasSeasonId_day: { vasSeasonId, day } },
    });
    if (existing?.frozenAt) {
      throw new BadRequestException('Round is frozen');
    }
    return this.prisma.triviaRound.upsert({
      where: { vasSeasonId_day: { vasSeasonId, day } },
      create: { vasSeasonId, pack: season.pack, day, questionIds },
      update: { questionIds },
    });
  }

  async freezeRound(roundId: string, now = new Date()) {
    return this.prisma.triviaRound.update({
      where: { id: roundId },
      data: { frozenAt: now },
    });
  }

  listAbuseFlags(resolved?: boolean) {
    return this.prisma.triviaAbuseFlag.findMany({
      where: resolved === undefined ? undefined : { resolved },
      include: {
        user: { select: { id: true, phone: true, email: true, firstName: true } },
        season: { select: { id: true, name: true, pack: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  resolveAbuseFlag(id: string) {
    return this.prisma.triviaAbuseFlag.update({
      where: { id },
      data: { resolved: true },
    });
  }

  // --- internals ---

  private publicSeason(season: {
    id: string;
    name: string;
    pack: TriviaPack;
    dailyEntryCoins: number;
    grandPrizeCoins: number;
    prizeFirstCoins: number;
    prizeSecondCoins: number;
    prizeThirdCoins: number;
    qualifierDays: number;
    startDate: Date;
    endDate: Date;
    status: VasSeasonStatus;
  }) {
    return {
      id: season.id,
      name: season.name,
      pack: season.pack,
      dailyEntryCoins: season.dailyEntryCoins,
      grandPrizeCoins: season.grandPrizeCoins,
      prizes: openQuizPrizes(season),
      qualifierDays: season.qualifierDays,
      startDate: season.startDate,
      endDate: season.endDate,
      status: season.status,
    };
  }

  private async billingSnapshot(
    userId: string,
    season: { id: string; dailyEntryCoins: number },
    day: Date,
  ) {
    const pass = await this.findPass(userId, season.id, day);
    const balanceCoins = await this.coins.getUserBalance(userId);
    const standing = await this.prisma.triviaSeasonStanding.findUnique({
      where: { userId_vasSeasonId: { userId, vasSeasonId: season.id } },
    });
    return {
      feeCoins: season.dailyEntryCoins,
      feeNaira: season.dailyEntryCoins,
      balanceCoins,
      dayCounts: Boolean(pass),
      qualifiedToday: Boolean(pass),
      seasonPoints: standing?.points ?? 0,
      qualifiedDays: standing?.qualifiedDays ?? 0,
    };
  }

  private presentAttempt(
    season: Parameters<TriviaService['publicSeason']>[0],
    billing: Awaited<ReturnType<TriviaService['billingSnapshot']>>,
    attempt: {
      id: string;
      currentIndex: number;
      score: number;
      wrongCount: number;
      completedAt: Date | null;
      lastLockedAt: Date | null;
      answers: Prisma.JsonValue;
    },
    questions: QuestionRow[],
    total: number,
  ) {
    const slots = this.slots(attempt);
    const justLocked = attempt.currentIndex > 0 ? slots[attempt.currentIndex - 1] : null;
    const lastQuestion = justLocked
      ? questions.find((q) => q.id === justLocked.questionId)
      : null;
    return {
      season: this.publicSeason(season),
      billing,
      unlocked: true,
      attempt: this.publicAttempt(attempt, total),
      question: this.currentQuestionPayload(attempt, questions),
      lastResult: justLocked?.lockedAt
        ? {
            correct: justLocked.correct,
            explanation: lastQuestion?.explanation ?? null,
          }
        : null,
    };
  }

  private publicAttempt(
    attempt: {
      id: string;
      currentIndex: number;
      score: number;
      wrongCount: number;
      completedAt: Date | null;
      lastLockedAt: Date | null;
    },
    total: number,
  ) {
    return {
      id: attempt.id,
      currentIndex: attempt.currentIndex,
      total,
      score: attempt.score,
      wrongCount: attempt.wrongCount,
      completed: Boolean(attempt.completedAt),
      lastLockedAt: attempt.lastLockedAt,
    };
  }

  private currentQuestionPayload(
    attempt: { currentIndex: number; completedAt: Date | null; answers: Prisma.JsonValue },
    questions: QuestionRow[],
  ) {
    if (attempt.completedAt) return null;
    const slots = this.slots(attempt);
    const slot = slots[attempt.currentIndex];
    if (!slot) return null;
    const question = questions.find((q) => q.id === slot.questionId);
    if (!question) return null;
    const options = question.options as string[];
    return {
      index: attempt.currentIndex,
      stem: question.stem,
      options: displayOptions(options, slot.optionOrder),
    };
  }

  private slots(attempt: { answers: Prisma.JsonValue }): TriviaAnswerSlot[] {
    return attempt.answers as unknown as TriviaAnswerSlot[];
  }

  private async requireOpenSeason(pack: TriviaPack, now: Date) {
    const season = await this.findSeason(pack, now);
    if (!season || season.status !== VasSeasonStatus.OPEN) {
      throw new BadRequestException(`No open ${pack === OPEN_PACK ? 'open quiz' : 'FC trivia'} season`);
    }
    if (now < season.startDate || now > season.endDate) {
      throw new BadRequestException('This season is not in play today');
    }
    return season;
  }

  private findSeason(pack: TriviaPack, now: Date) {
    return this.prisma.vasSeason.findFirst({
      where: {
        pack,
        status: VasSeasonStatus.OPEN,
        startDate: { lte: now },
        endDate: { gte: now },
      },
      orderBy: { startDate: 'desc' },
    });
  }

  private async assertPackAccess(userId: string, pack: TriviaPack) {
    if (pack !== FC_PACK) return;
    const [regs, links] = await Promise.all([
      this.prisma.leagueRegistration.count({ where: { userId } }),
      this.prisma.gamingPlatformLink.count({ where: { userId } }),
    ]);
    if (regs + links === 0) {
      throw new ForbiddenException('FC trivia is for registered oneVone FC players');
    }
  }

  private findPass(userId: string, vasSeasonId: string, day: Date) {
    return this.prisma.triviaDayPass.findUnique({
      where: { userId_vasSeasonId_day: { userId, vasSeasonId, day } },
    });
  }

  private async ensureDayPass(
    userId: string,
    season: { id: string; dailyEntryCoins: number },
    day: Date,
    _channel: TriviaChannel,
    opts?: { allowWallet?: boolean },
  ) {
    const existing = await this.findPass(userId, season.id, day);
    if (existing) return existing;
    if (season.dailyEntryCoins <= 0) {
      return this.prisma.triviaDayPass.create({
        data: {
          userId,
          vasSeasonId: season.id,
          day,
          source: TriviaDayPassSource.FREE,
        },
      });
    }
    const vasQualified = await this.prisma.vasCharge.findFirst({
      where: {
        day,
        qualified: true,
        subscription: { userId, vasSeasonId: season.id, status: VasSubscriptionStatus.ACTIVE },
      },
    });
    if (vasQualified) {
      return this.prisma.triviaDayPass.create({
        data: {
          userId,
          vasSeasonId: season.id,
          day,
          source: TriviaDayPassSource.VAS,
        },
      });
    }
    if (opts?.allowWallet === false) {
      throw new BadRequestException(
        'This number is linked to an account. Sign in to spend those coins. You can still answer; the day counts after it is paid.',
      );
    }
    const debit = await this.coins.debitEntry(
      userId,
      season.dailyEntryCoins,
      { competitionType: CoinCompetitionType.VAS_SEASON, competitionId: season.id },
      {
        referenceType: 'TriviaDayEntry',
        referenceId: `${userId}:${season.id}:${day.toISOString().slice(0, 10)}`,
      },
    );
    return this.prisma.triviaDayPass.create({
      data: {
        userId,
        vasSeasonId: season.id,
        day,
        source: TriviaDayPassSource.WALLET,
        postingId: debit.postingId,
      },
    });
  }

  private async getOrCreateRound(
    season: { id: string; pack: TriviaPack },
    day: Date,
    now: Date,
  ) {
    const existing = await this.prisma.triviaRound.findUnique({
      where: { vasSeasonId_day: { vasSeasonId: season.id, day } },
    });
    if (existing) {
      if (!existing.frozenAt && now >= freezeDeadlineUtc(day)) {
        return this.prisma.triviaRound.update({
          where: { id: existing.id },
          data: { frozenAt: now },
        });
      }
      return existing;
    }
    const count = season.pack === OPEN_PACK ? QUESTIONS_PER_OPEN_ROUND : QUESTIONS_PER_FC_ROUND;
    const week = watWeekBounds(now);
    const weekRounds = await this.prisma.triviaRound.findMany({
      where: { day: { gte: week.start, lte: week.end } },
      select: { questionIds: true },
    });
    const blocked = new Set(weekRounds.flatMap((round) => round.questionIds));
    const pool = await this.prisma.triviaQuestion.findMany({
      where: { pack: season.pack, active: true },
      select: { id: true },
    });
    let questionIds: string[];
    try {
      questionIds = pickRandomQuestionIds({ pool, count, blockedIds: blocked });
    } catch {
      throw new BadRequestException('Not enough questions left this week');
    }
    const frozenAt = now >= freezeDeadlineUtc(day) ? now : null;
    let created;
    try {
      created = await this.prisma.triviaRound.create({
        data: {
          vasSeasonId: season.id,
          pack: season.pack,
          day,
          questionIds,
          frozenAt,
        },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        return this.prisma.triviaRound.findUniqueOrThrow({
          where: { vasSeasonId_day: { vasSeasonId: season.id, day } },
        });
      }
      throw err;
    }
    await Promise.all(
      questionIds.map((id) =>
        this.prisma.triviaQuestion.update({
          where: { id },
          data: { timesSelected: { increment: 1 } },
        }),
      ),
    );
    return created;
  }

  private async getOrCreateDailyAttempt(
    userId: string,
    vasSeasonId: string,
    round: { id: string; questionIds: string[] },
    channel: TriviaChannel,
  ) {
    const existing = await this.prisma.triviaAttempt.findUnique({
      where: { userId_roundId: { userId, roundId: round.id } },
    });
    if (existing) return existing;
    try {
      return await this.prisma.triviaAttempt.create({
        data: {
          userId,
          vasSeasonId,
          roundId: round.id,
          channel,
          answers: buildAnswerSlots(round.questionIds, userId, round.id) as unknown as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        return this.prisma.triviaAttempt.findUniqueOrThrow({
          where: { userId_roundId: { userId, roundId: round.id } },
        });
      }
      throw err;
    }
  }

  private async loadQuestions(ids: string[]): Promise<QuestionRow[]> {
    const rows = await this.prisma.triviaQuestion.findMany({ where: { id: { in: ids } } });
    const byId = new Map(rows.map((q) => [q.id, q]));
    return ids.map((id) => {
      const q = byId.get(id);
      if (!q) throw new NotFoundException('A scheduled question is missing');
      return q;
    });
  }

  private async lockSlot(
    attempt: {
      id: string;
      currentIndex: number;
      completedAt: Date | null;
      answers: Prisma.JsonValue;
    },
    questions: QuestionRow[],
    displayIndex: number,
    now: Date,
  ) {
    const slots = this.slots(attempt);
    const slot = slots[attempt.currentIndex];
    if (!slot) {
      throw new BadRequestException('No question to answer');
    }
    if (slot.lockedAt) {
      return this.prisma.triviaAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    }
    const question = questions.find((q) => q.id === slot.questionId);
    if (!question) throw new NotFoundException('Question not found');
    slots[attempt.currentIndex] = gradeDisplayChoice(slot, displayIndex, question.correctIndex, now);
    const { score, wrongCount } = scoreSlots(slots);
    const nextIndex = attempt.currentIndex + 1;
    const completed = nextIndex >= slots.length;
    return this.prisma.triviaAttempt.update({
      where: { id: attempt.id },
      data: {
        answers: slots as unknown as Prisma.InputJsonValue,
        currentIndex: completed ? slots.length : nextIndex,
        score,
        wrongCount,
        lastLockedAt: now,
        completedAt: completed ? now : null,
      },
    });
  }

  private async countFinishedRound(userId: string, vasSeasonId: string, day: Date) {
    const round = await this.prisma.triviaRound.findUnique({
      where: { vasSeasonId_day: { vasSeasonId, day } },
    });
    if (!round) return;
    const attempt = await this.prisma.triviaAttempt.findUnique({
      where: { userId_roundId: { userId, roundId: round.id } },
    });
    if (attempt?.completedAt) {
      await this.applyStanding(userId, vasSeasonId, attempt, round.questionIds.length);
    }
  }

  private signPlayToken(userId: string, exp: number): string {
    const body = `${userId}.${exp}`;
    const sig = createHmac('sha256', this.playSecret()).update(body).digest('base64url');
    return `${body}.${sig}`;
  }

  private playUserId(token: string, now: Date): string {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Enter your phone number to play');
    }
    const [userId, expRaw, sig] = parts;
    const expected = createHmac('sha256', this.playSecret()).update(`${userId}.${expRaw}`).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Enter your phone number to play');
    }
    if (Number(expRaw) < now.getTime()) {
      throw new UnauthorizedException('That session expired. Enter your phone number again.');
    }
    return userId;
  }

  private playSecret(): string {
    return this.config.get('JWT_SECRET') || 'trivia-play';
  }

  private formatLocalPhone(msisdn: string): string {
    const local = msisdn.startsWith('234') && msisdn.length > 3 ? `0${msisdn.slice(3)}` : msisdn;
    const match = local.match(/^(\d{4})(\d{3})(\d+)$/);
    return match ? `${match[1]} ${match[2]} ${match[3]}` : local;
  }

  private async applyStanding(
    userId: string,
    vasSeasonId: string,
    attempt: { score: number; wrongCount: number; completedAt: Date | null },
    questionCount: number,
  ) {
    const completedAt = attempt.completedAt ?? new Date();
    const standing = await this.prisma.triviaSeasonStanding.upsert({
      where: { userId_vasSeasonId: { userId, vasSeasonId } },
      create: {
        userId,
        vasSeasonId,
        points: attempt.score,
        wrongCount: attempt.wrongCount,
        qualifiedDays: 1,
        lastCompletedAt: completedAt,
      },
      update: {
        points: { increment: attempt.score },
        wrongCount: { increment: attempt.wrongCount },
        qualifiedDays: { increment: 1 },
        lastCompletedAt: completedAt,
      },
    });
    if (attempt.score === questionCount && standing.qualifiedDays >= 3 && standing.points === standing.qualifiedDays * questionCount) {
      await this.flagAbuse(userId, vasSeasonId, TriviaAbuseKind.PERFECT_SEASON, {
        qualifiedDays: standing.qualifiedDays,
        points: standing.points,
      });
    }
    return standing;
  }

  private async flagAbuse(
    userId: string,
    vasSeasonId: string,
    kind: TriviaAbuseKind,
    details: Record<string, unknown>,
  ) {
    const existing = await this.prisma.triviaAbuseFlag.findFirst({
      where: { userId, vasSeasonId, kind, resolved: false },
    });
    if (existing) return existing;
    return this.prisma.triviaAbuseFlag.create({
      data: { userId, vasSeasonId, kind, details: details as Prisma.InputJsonValue },
    });
  }

  private assertQuestionShape(options: unknown, correctIndex: number) {
    if (!Array.isArray(options) || options.length !== 4 || options.some((o) => typeof o !== 'string' || !o.trim())) {
      throw new BadRequestException('Each question needs exactly 4 short options');
    }
    if (correctIndex < 0 || correctIndex > 3) {
      throw new BadRequestException('correctIndex must be 0–3');
    }
  }

  private async dispatchSms(msisdn: string, command: ReturnType<typeof parseSmsCommand>, now: Date): Promise<string[]> {
    if (command.type === 'HELP' || command.type === 'UNKNOWN') {
      return [helpText()];
    }
    if (command.type === 'STOP') {
      return this.smsStop(msisdn);
    }
    const sessionUser = await this.resolveSmsUser(msisdn, command.type === 'PLAY' && command.pack === OPEN_PACK);
    if (command.type === 'YES') {
      return this.smsYes(sessionUser.id, now);
    }
    if (command.type === 'SCORE') {
      return this.smsScore(sessionUser.id, now);
    }
    if (command.type === 'PLAY') {
      return this.smsPlay(sessionUser, msisdn, command.pack, now);
    }
    if (command.type === 'ANSWER') {
      return this.smsAnswer(sessionUser, msisdn, command.displayIndex, now);
    }
    return [helpText()];
  }

  private async smsStop(msisdn: string): Promise<string[]> {
    const subs = await this.prisma.vasSubscription.findMany({
      where: {
        OR: [{ msisdn }, { user: { phone: msisdn } }],
        status: { in: [VasSubscriptionStatus.ACTIVE, VasSubscriptionStatus.PENDING_CONFIRMATION] },
      },
    });
    for (const sub of subs) {
      await this.vas.stop(sub.userId, sub.vasSeasonId);
    }
    return ['Stopped. No further airtime charges. Coins you already bought stay.'];
  }

  private async smsYes(userId: string, now: Date): Promise<string[]> {
    const season = await this.findSeason(OPEN_PACK, now);
    if (!season) return ['No open quiz season right now.'];
    const sub = await this.prisma.vasSubscription.findUnique({
      where: { userId_vasSeasonId: { userId, vasSeasonId: season.id } },
    });
    if (!sub) {
      return ['Text PLAY first to start, then YES to confirm airtime.'];
    }
    if (sub.status !== VasSubscriptionStatus.ACTIVE) {
      await this.vas.confirmDoubleOptIn(userId, season.id);
    }
    return ['Confirmed. Text PLAY to use today’s entry. STOP cancels future charges.'];
  }

  private async smsScore(userId: string, now: Date): Promise<string[]> {
    const open = await this.myStanding(userId, OPEN_PACK, now);
    const fc = await this.myStanding(userId, FC_PACK, now);
    const lines = ['SCORE'];
    if (open?.standing) {
      lines.push(
        `Open: ${open.standing.points} pts, ${open.standing.qualifiedDays} days qualified.`,
      );
    } else {
      lines.push('Open: no score yet.');
    }
    if (fc?.standing) {
      lines.push(`FC: ${fc.standing.points} pts, ${fc.standing.qualifiedDays} days qualified.`);
    }
    const today = await this.prisma.triviaAttempt.findFirst({
      where: {
        userId,
        round: { day: watDayUtc(now) },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (today) {
      lines.push(`Today: ${today.score} correct so far.`);
    }
    return [lines.join(' ')];
  }

  private async smsPlay(
    user: { id: string; isGuest: boolean },
    msisdn: string,
    pack: TriviaPack,
    now: Date,
  ): Promise<string[]> {
    if (pack === FC_PACK && user.isGuest) {
      return ['FC trivia is for oneVone players. Sign up in the app, then text PLAY FC from this number.'];
    }
    const season = await this.findSeason(pack, now);
    if (!season || season.status !== VasSeasonStatus.OPEN) {
      return [`No ${pack === OPEN_PACK ? 'open quiz' : 'FC trivia'} season right now.`];
    }
    await this.prisma.triviaSmsSession.upsert({
      where: { msisdn },
      create: { msisdn, userId: user.id, pack },
      update: { userId: user.id, pack },
    });
    const sub = await this.prisma.vasSubscription.findUnique({
      where: { userId_vasSeasonId: { userId: user.id, vasSeasonId: season.id } },
    });
    if (!sub) {
      await this.vas.subscribe(user.id, season.id, msisdn);
      return [
        `Reply YES to confirm daily airtime of ${season.dailyEntryCoins} coins (₦${season.dailyEntryCoins}) for ${season.name}. STOP cancels.`,
      ];
    }
    if (sub.status === VasSubscriptionStatus.PENDING_CONFIRMATION) {
      return ['Reply YES to confirm airtime, then PLAY.'];
    }
    try {
      await this.assertPackAccess(user.id, pack);
      await this.ensureDayPass(user.id, season, watDayUtc(now), TriviaChannel.SMS);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not unlock today';
      const balance = await this.coins.getUserBalance(user.id);
      return [
        `Today’s entry is ${season.dailyEntryCoins} coins (₦${season.dailyEntryCoins}). You have ${balance} coins. ${message}`,
      ];
    }
    const presented = await this.today(user.id, pack, now);
    return this.smsQuestionFromPresented(presented);
  }

  private async smsAnswer(
    user: { id: string },
    msisdn: string,
    displayIndex: number,
    now: Date,
  ): Promise<string[]> {
    const session = await this.prisma.triviaSmsSession.findUnique({ where: { msisdn } });
    const pack = session?.pack ?? OPEN_PACK;
    const ko = await this.findOpenMatchForUser(user.id, now);
    if (ko && isInKnockoutWindow(now, { start: ko.windowStart, end: ko.windowEnd })) {
      const result = await this.lockKnockoutAnswer(user.id, ko.id, displayIndex, TriviaChannel.SMS, now);
      const mark = result.lastResult?.correct ? 'Correct.' : 'Wrong.';
      if (!result.question) {
        return [`${mark} Match score ${result.attempt.score}/${result.attempt.total}.`];
      }
      const q = result.question;
      return [
        `${mark} ${formatQuestionSms(q.index, result.attempt.total, q.stem, q.options)}`,
      ];
    }
    try {
      const presented = await this.lockAnswer(
        user.id,
        { pack, displayIndex, channel: TriviaChannel.SMS },
        now,
      );
      const mark = presented.lastResult?.correct ? 'Correct.' : presented.lastResult ? 'Wrong.' : 'Already locked.';
      if (!presented.question) {
        return [`${mark} Day done: ${presented.attempt.score}/${presented.attempt.total}. Text SCORE for season totals.`];
      }
      return [
        `${mark} ${formatQuestionSms(presented.question.index, presented.attempt.total, presented.question.stem, presented.question.options)}`,
      ];
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not save answer';
      return [message];
    }
  }

  private smsQuestionFromPresented(presented: {
    question: { index: number; stem: string; options: string[] } | null;
    attempt: { score: number; total: number } | null;
    billing: { feeCoins: number; feeNaira: number; balanceCoins: number; dayCounts: boolean };
  }): string[] {
    if (!presented.question || !presented.attempt) {
      return ['Today is done. Text SCORE for totals.'];
    }
    const header = presented.attempt.score === 0 && presented.question.index === 0
      ? `Today ${presented.billing.feeCoins} coins (₦${presented.billing.feeNaira}). This day ${presented.billing.dayCounts ? 'counts' : 'does not count'}. ${presented.billing.balanceCoins} coins left.\n`
      : '';
    return [
      `${header}${formatQuestionSms(presented.question.index, presented.attempt.total, presented.question.stem, presented.question.options)}`,
    ];
  }

  private async resolveSmsUser(msisdn: string, createIfMissing: boolean): Promise<{ id: string; isGuest: boolean }> {
    const byPhone = await this.prisma.user.findFirst({ where: { phone: msisdn, deletedAt: null } });
    if (byPhone) {
      await this.maybeFlagSharedMsisdn(byPhone.id, msisdn);
      return { id: byPhone.id, isGuest: !byPhone.email };
    }
    const sub = await this.prisma.vasSubscription.findFirst({
      where: { msisdn },
      orderBy: { createdAt: 'desc' },
    });
    if (sub) return { id: sub.userId, isGuest: false };
    const session = await this.prisma.triviaSmsSession.findUnique({ where: { msisdn } });
    if (session) return { id: session.userId, isGuest: true };
    if (!createIfMissing) {
      throw new BadRequestException('Text PLAY to start the open quiz.');
    }
    const user = await this.prisma.user.create({
      data: { phone: msisdn },
    });
    return { id: user.id, isGuest: true };
  }

  private async maybeFlagSharedMsisdn(userId: string, msisdn: string) {
    const others = await this.prisma.vasSubscription.findMany({
      where: { msisdn, userId: { not: userId } },
      select: { userId: true, vasSeasonId: true },
    });
    for (const other of others) {
      await this.flagAbuse(userId, other.vasSeasonId, TriviaAbuseKind.SHARED_MSISDN, { msisdn, otherUserId: other.userId });
      await this.flagAbuse(other.userId, other.vasSeasonId, TriviaAbuseKind.SHARED_MSISDN, { msisdn, otherUserId: userId });
    }
  }

  private matchQuestionIds(match: { questionIds: string[]; tiebreakerQuestionId: string | null }): string[] {
    return match.tiebreakerQuestionId
      ? [...match.questionIds, match.tiebreakerQuestionId]
      : match.questionIds;
  }

  private publicMatch(match: {
    id: string;
    round: TriviaMatchRound;
    matchOrder: number;
    player1Id: string | null;
    player2Id: string | null;
    windowStart: Date;
    windowEnd: Date;
    status: TriviaMatchStatus;
  }) {
    return {
      id: match.id,
      round: match.round,
      matchOrder: match.matchOrder,
      player1Id: match.player1Id,
      player2Id: match.player2Id,
      windowStart: match.windowStart,
      windowEnd: match.windowEnd,
      status: match.status,
    };
  }

  private async findOpenMatchForUser(userId: string, now: Date) {
    return this.prisma.triviaMatch.findFirst({
      where: {
        status: { in: [TriviaMatchStatus.SCHEDULED, TriviaMatchStatus.IN_PLAY] },
        OR: [{ player1Id: userId }, { player2Id: userId }],
        windowEnd: { gte: now },
      },
      orderBy: { windowStart: 'asc' },
    });
  }

  private async getOrCreateKnockoutAttempt(
    userId: string,
    match: { id: string; knockoutId: string; questionIds: string[]; tiebreakerQuestionId: string | null },
    channel: TriviaChannel,
  ) {
    const existing = await this.prisma.triviaAttempt.findUnique({
      where: { userId_knockoutMatchId: { userId, knockoutMatchId: match.id } },
    });
    if (existing) return existing;
    const knockout = await this.prisma.triviaKnockout.findUniqueOrThrow({ where: { id: match.knockoutId } });
    const ids = match.questionIds;
    return this.prisma.triviaAttempt.create({
      data: {
        userId,
        vasSeasonId: knockout.vasSeasonId,
        knockoutMatchId: match.id,
        channel,
        answers: buildAnswerSlots(ids, userId, match.id) as unknown as Prisma.InputJsonValue,
      },
    });
  }

  private async lockKnockoutAnswer(
    userId: string,
    matchId: string,
    displayIndex: number,
    channel: TriviaChannel,
    now: Date,
  ) {
    const match = await this.prisma.triviaMatch.findUnique({ where: { id: matchId } });
    if (!match) throw new NotFoundException('Match not found');
    if (match.player1Id !== userId && match.player2Id !== userId) {
      throw new ForbiddenException('You are not in this match');
    }
    if (!isInKnockoutWindow(now, { start: match.windowStart, end: match.windowEnd })) {
      throw new BadRequestException('Knockout window is 18:00–23:59 WAT');
    }
    if (match.status === TriviaMatchStatus.COMPLETED) {
      throw new BadRequestException('This match is over');
    }
    const questions = await this.loadQuestions(match.questionIds);
    const attempt = await this.getOrCreateKnockoutAttempt(userId, match, channel);
    if (attempt.completedAt && attempt.currentIndex >= match.questionIds.length) {
      if (await this.needsTiebreaker(match, attempt, now)) {
        return this.lockTiebreaker(userId, match, displayIndex, now);
      }
      throw new BadRequestException('You already finished this match');
    }
    const updated = await this.lockSlot(attempt, questions, displayIndex, now);
    const last = this.slots(updated)[updated.currentIndex > 0 ? updated.currentIndex - 1 : 0];
    const lastQ = questions.find((q) => q.id === last?.questionId);
    if (updated.completedAt) {
      await this.maybeResolveMatch(match.id, now);
    }
    return {
      match: this.publicMatch(match),
      attempt: this.publicAttempt(updated, match.questionIds.length),
      question: this.currentQuestionPayload(updated, questions),
      lastResult: last?.lockedAt
        ? { correct: last.correct, explanation: lastQ?.explanation ?? null }
        : null,
    };
  }

  private async needsTiebreaker(
    match: { player1Id: string | null; player2Id: string | null; tiebreakerQuestionId: string | null },
    attempt: { userId?: string; score: number },
    _now: Date,
  ) {
    if (!match.tiebreakerQuestionId) return false;
    const a1 = match.player1Id
      ? await this.prisma.triviaAttempt.findUnique({
          where: { userId_knockoutMatchId: { userId: match.player1Id, knockoutMatchId: (attempt as { knockoutMatchId?: string }).knockoutMatchId ?? '' } },
        })
      : null;
    return Boolean(a1);
  }

  private async lockTiebreaker(
    userId: string,
    match: { id: string; tiebreakerQuestionId: string | null; questionIds: string[] },
    displayIndex: number,
    now: Date,
  ) {
    if (!match.tiebreakerQuestionId) {
      throw new BadRequestException('No tiebreaker');
    }
    const attempt = await this.prisma.triviaAttempt.findUniqueOrThrow({
      where: { userId_knockoutMatchId: { userId, knockoutMatchId: match.id } },
    });
    const slots = this.slots(attempt);
    if (slots.some((s) => s.questionId === match.tiebreakerQuestionId && s.lockedAt)) {
      throw new BadRequestException('Tiebreaker already locked');
    }
    const extra = buildAnswerSlots([match.tiebreakerQuestionId], userId, `${match.id}:tb`)[0];
    const questions = await this.loadQuestions([match.tiebreakerQuestionId]);
    const graded = gradeDisplayChoice(extra, displayIndex, questions[0].correctIndex, now);
    slots.push(graded);
    const { score, wrongCount } = scoreSlots(slots);
    const updated = await this.prisma.triviaAttempt.update({
      where: { id: attempt.id },
      data: {
        answers: slots as unknown as Prisma.InputJsonValue,
        score,
        wrongCount,
        lastLockedAt: now,
        currentIndex: slots.length,
        completedAt: now,
      },
    });
    await this.maybeResolveMatch(match.id, now);
    return {
      match: this.publicMatch(await this.prisma.triviaMatch.findUniqueOrThrow({ where: { id: match.id } })),
      attempt: this.publicAttempt(updated, match.questionIds.length + 1),
      question: null,
      lastResult: { correct: graded.correct, explanation: questions[0].explanation },
    };
  }

  async maybeResolveMatch(matchId: string, now = new Date()) {
    const match = await this.prisma.triviaMatch.findUnique({ where: { id: matchId } });
    if (!match || match.status === TriviaMatchStatus.COMPLETED) return match;
    const a1 = match.player1Id
      ? await this.prisma.triviaAttempt.findUnique({
          where: { userId_knockoutMatchId: { userId: match.player1Id, knockoutMatchId: matchId } },
        })
      : null;
    const a2 = match.player2Id
      ? await this.prisma.triviaAttempt.findUnique({
          where: { userId_knockoutMatchId: { userId: match.player2Id, knockoutMatchId: matchId } },
        })
      : null;
    const windowClosed = now > match.windowEnd;
    const p1Done = Boolean(a1?.completedAt);
    const p2Done = Boolean(a2?.completedAt);
    if (!windowClosed && (!p1Done || !p2Done) && match.player1Id && match.player2Id) {
      return match;
    }
    const s1 = a1?.score ?? 0;
    const s2 = a2?.score ?? 0;
    let winnerId: string | null = null;
    if (match.player1Id && !match.player2Id) winnerId = match.player1Id;
    else if (match.player2Id && !match.player1Id) winnerId = match.player2Id;
    else if (s1 > s2) winnerId = match.player1Id;
    else if (s2 > s1) winnerId = match.player2Id;
    else {
      const t1 = a1?.lastLockedAt?.getTime() ?? Number.POSITIVE_INFINITY;
      const t2 = a2?.lastLockedAt?.getTime() ?? Number.POSITIVE_INFINITY;
      if (t1 < t2) winnerId = match.player1Id;
      else if (t2 < t1) winnerId = match.player2Id;
      else winnerId = (match.player1Seed ?? 99) <= (match.player2Seed ?? 99) ? match.player1Id : match.player2Id;
    }
    const updated = await this.prisma.triviaMatch.update({
      where: { id: matchId },
      data: {
        status: TriviaMatchStatus.COMPLETED,
        winnerId,
        player1Score: s1,
        player2Score: s2,
      },
    });
    if (winnerId && match.nextMatchId) {
      const slot = match.nextSlot === 1 ? 'player2Id' : 'player1Id';
      await this.prisma.triviaMatch.update({
        where: { id: match.nextMatchId },
        data: { [slot]: winnerId, status: TriviaMatchStatus.IN_PLAY },
      });
    }
    if (winnerId && match.round === TriviaMatchRound.FINAL) {
      await this.creditKnockoutWinner(match.knockoutId, winnerId);
    }
    return updated;
  }

  private async creditKnockoutWinner(knockoutId: string, userId: string) {
    const knockout = await this.prisma.triviaKnockout.findUniqueOrThrow({
      where: { id: knockoutId },
      include: { season: true },
    });
    if (knockout.status === TriviaKnockoutStatus.COMPLETED) return;
    const coins = knockout.season.grandPrizeCoins;
    const competition = {
      competitionType: CoinCompetitionType.VAS_SEASON,
      competitionId: knockout.vasSeasonId,
    };
    if (coins > 0) {
      await this.coins.ensurePrizeCovered(competition, coins);
      await this.coins.creditPrize(userId, coins, competition, {
        referenceType: 'TriviaKnockoutPrize',
        referenceId: knockoutId,
      });
    }
    await this.coins.releaseSurplus(competition, {
      referenceType: 'TriviaKnockoutSeason',
      referenceId: knockout.vasSeasonId,
    });
    await this.prisma.triviaKnockout.update({
      where: { id: knockoutId },
      data: { status: TriviaKnockoutStatus.COMPLETED },
    });
    await this.prisma.vasSeason.update({
      where: { id: knockout.vasSeasonId },
      data: { status: VasSeasonStatus.COMPLETED },
    });
  }
}
