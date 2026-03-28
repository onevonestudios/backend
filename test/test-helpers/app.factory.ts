import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as express from 'express';
import * as path from 'path';

import { AppModule } from '../../src/app.module';
import { ConfigService } from '../../src/config/config.service';
import { HttpExceptionFilter } from '../../src/common/filters/http-exception.filter';
import { PrismaService } from '../../src/database/prisma.service';

import { EmailService } from '../../src/common/email/email.service';
import { FileUploadService } from '../../src/common/file-upload/file-upload.service';
import { ScoreScannerService, ScanResult } from '../../src/score-scanner/score-scanner.service';
import { StripeService } from '../../src/payment/stripe.service';

export type EmailMockState = {
  verificationOtps: string[];
  sent: Array<{ to: string; subject: string }>;
};

export type ScoreScannerMockState = {
  nextScanResult: ScanResult | null;
};

export type FileUploadMockState = {
  uploaded: Array<{ filename?: string; mimeType?: string; size?: number }>;
};

export type TestApp = {
  app: INestApplication;
  prisma: PrismaService;
  emailState: EmailMockState;
  scoreScannerState: ScoreScannerMockState;
  fileUploadState: FileUploadMockState;
};

function createEmailMock(emailState: EmailMockState): Partial<EmailService> {
  return {
    async sendVerificationEmail(email: string, otp: string) {
      emailState.verificationOtps.push(otp);
    },
    async sendWithdrawalConfirmationEmail() {
      return;
    },
    async sendMarketplaceListingOtpEmail() {
      return;
    },
    async sendMarketplaceBuyOtpEmail() {
      return;
    },
    async sendPasswordResetEmail() {
      return;
    },
    async sendSkillVerificationNotification() {
      return;
    },
    async sendMatchResultConfirmationRequest(email: string) {
      emailState.sent.push({ to: email, subject: 'Match Result Confirmation Required' });
    },
    async sendPromotionRelegationNotification() {
      return;
    },
    async sendMatchReminderEmail() {
      return;
    },
    async sendMatchScheduleUpdatedEmail() {
      return;
    },
    async sendEmail(email: string, subject: string) {
      emailState.sent.push({ to: email, subject });
    },
    async sendInvitationEmail() {
      return;
    },
    async sendAccountDeletionEmail() {
      return;
    },
  } as Partial<EmailService>;
}

function createScoreScannerMock(scoreScannerState: ScoreScannerMockState): Partial<ScoreScannerService> {
  return {
    async getScoreFromScreenshot() {
      return scoreScannerState.nextScanResult;
    },
  } as Partial<ScoreScannerService>;
}

function createFileUploadMock(fileUploadState: FileUploadMockState): Partial<FileUploadService> {
  return {
    async uploadImage(file: Express.Multer.File) {
      fileUploadState.uploaded.push({
        filename: file?.originalname,
        mimeType: file?.mimetype,
        size: file?.size,
      });
      return '/uploads/test-uploaded.jpg';
    },
    async uploadAvatar(file: Express.Multer.File) {
      fileUploadState.uploaded.push({
        filename: file?.originalname,
        mimeType: file?.mimetype,
        size: file?.size,
      });
      return 'https://cdn.example.test/dev/avatars/2025-01-01/test-avatar.jpg';
    },
    isHostedInOurStorage(url: string) {
      return url.startsWith('https://cdn.example.test/');
    },
    async deleteFile() {
      return;
    },
  } as Partial<FileUploadService>;
}

function createStripeMock(): Partial<StripeService> {
  // Only needed if tests call wallet/intent creation endpoints.
  return {
    isConfigured() {
      return true;
    },
    async createPaymentIntent() {
      return { clientSecret: 'test_client_secret', paymentIntentId: 'pi_test' };
    },
    async retrievePaymentIntent() {
      throw new Error('Stripe retrievePaymentIntent not implemented in test mock');
    },
  } as Partial<StripeService>;
}

export async function createTestApp(overrides?: {
  emailState?: EmailMockState;
  scoreScannerState?: ScoreScannerMockState;
  fileUploadState?: FileUploadMockState;
}): Promise<TestApp> {
  const emailState: EmailMockState = overrides?.emailState ?? { verificationOtps: [], sent: [] };
  const scoreScannerState: ScoreScannerMockState = overrides?.scoreScannerState ?? { nextScanResult: null };
  const fileUploadState: FileUploadMockState = overrides?.fileUploadState ?? { uploaded: [] };

  const moduleFixture = Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(EmailService)
    .useValue(createEmailMock(emailState))
    .overrideProvider(ScoreScannerService)
    .useValue(createScoreScannerMock(scoreScannerState))
    .overrideProvider(FileUploadService)
    .useValue(createFileUploadMock(fileUploadState))
    .overrideProvider(StripeService)
    .useValue(createStripeMock());

  const module = await moduleFixture.compile();
  const app = module.createNestApplication<NestExpressApplication>();

  // Match production bootstrapping for route prefix & error handling.
  app.enableCors({
    origin: true,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'X-Requested-With', 'Idempotency-Key'],
    exposedHeaders: ['Content-Range', 'X-Content-Range'],
  });

  app.setGlobalPrefix('api/v1');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: false,
      forbidNonWhitelisted: false,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  app.useGlobalFilters(new HttpExceptionFilter());

  // Serve uploaded files (not required for mocked upload flow, but consistent).
  const configService = app.get(ConfigService);
  const uploadDest = configService.fileUpload.uploadDest;
  const uploadsPath = path.join(process.cwd(), uploadDest);
  app.use('/uploads', express.static(uploadsPath));

  await app.init();

  const prisma = app.get(PrismaService);

  return {
    app,
    prisma,
    emailState,
    scoreScannerState,
    fileUploadState,
  };
}

