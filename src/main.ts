import 'dotenv/config';
import * as Sentry from '@sentry/node';

if (process.env.SENTRY_DSN && process.env.NODE_ENV === 'production') {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV ?? 'development',
    tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 0,
  });
}

// Node.js < 18 does not expose the Fetch API globals (Headers, Request, Response, fetch).
// Packages like `resend` require them. Polyfill from `undici` (already a transitive dep)
// before any module that depends on these globals is instantiated.
if (typeof globalThis.Headers === 'undefined') {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Headers, Request, Response, fetch: undiciFetch } = require('undici') as {
    Headers: typeof globalThis.Headers;
    Request: typeof globalThis.Request;
    Response: typeof globalThis.Response;
    fetch: typeof globalThis.fetch;
  };
  globalThis.Headers = Headers;
  globalThis.Request = Request;
  globalThis.Response = Response;
  if (typeof globalThis.fetch === 'undefined') {
    globalThis.fetch = undiciFetch;
  }
}

import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import * as express from 'express';
import { AppModule } from './app.module';
import { ConfigService } from './config/config.service';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';

if (!process.env.TZ) {
  process.env.TZ = 'Africa/Lagos';
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });

  const configService = app.get(ConfigService);

  if (!configService.get('VOD_ANALYSIS_ENABLED')) {
    new Logger('Bootstrap').warn(
      'VOD_ANALYSIS_ENABLED is false: VOD content analysis and related risk trust factors (verification code, score match) will not run for rooms without enqueued jobs. Enable in env for full stream-path auto-confirmation.',
    );
  }

  // Serve uploaded files (match result screenshots, dispute evidence, etc.) at /uploads
  const uploadDest = configService.fileUpload.uploadDest;
  const uploadsPath = path.join(process.cwd(), uploadDest);
  app.use('/uploads', express.static(uploadsPath));

  // Enable CORS for frontend API access (all origins allowed)
  app.enableCors({
    origin: true,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'X-Requested-With',
      'Idempotency-Key',
      'X-Spectator-Id',
    ],
    exposedHeaders: ['Content-Range', 'X-Content-Range'],
  });

  // Global validation pipe
  // Note: whitelist and forbidNonWhitelisted are disabled to work with Zod DTOs
  // Zod schemas use .strict() to reject unknown properties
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

  // Global exception filter
  app.useGlobalFilters(new HttpExceptionFilter());

  // Set global API prefix
  app.setGlobalPrefix('api/v1');

  // Swagger setup
  if (configService.swagger.enabled) {
    const config = new DocumentBuilder()
      .setTitle('oneVoneStudios API')
      .setDescription('API documentation for oneVoneStudios - EA Sports FC Competitive League Platform')
      .setVersion('1.0')
      .addBearerAuth(
        {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
        'JWT-auth',
      )
      .addTag('Authentication', 'User authentication and authorization')
      .addTag('Users', 'User management and profiles')
      .addTag('Skill Verification', 'Skill verification and tier assignment')
      .addTag('Leagues', 'League management and registration')
      .addTag('Seasons', 'Season hierarchy and admin')
      .addTag('Matches', 'Match results and disputes')
      .addTag('Statistics', 'League standings and player statistics')
      .addTag('Promotion & Relegation', 'Season end processing and tier changes')
      .addTag('Contact', 'Public website contact form')
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api', app, document, {
      swaggerOptions: {
        persistAuthorization: true,
      },
    });
  }

  const port = configService.app.port;
  await app.listen(port);

  console.log(`Application is running on: http://localhost:${port}`);
  if (configService.swagger.enabled) {
    console.log(`Swagger documentation: http://localhost:${port}/api`);
  }
}
bootstrap();
