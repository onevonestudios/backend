import 'dotenv/config';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import * as express from 'express';
import { AppModule } from './app.module';
import { ConfigService } from './config/config.service';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });

  const configService = app.get(ConfigService);

  // Serve uploaded files (match result screenshots, dispute evidence, etc.) at /uploads
  const uploadDest = configService.fileUpload.uploadDest;
  const uploadsPath = path.join(process.cwd(), uploadDest);
  app.use('/uploads', express.static(uploadsPath));

  // Enable CORS
  const allowedOrigins = [
    configService.app.frontendUrl,
    'http://localhost:3000', // Next.js default port
    'http://localhost:3001', // Alternative frontend port
  ].filter(Boolean);

  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps or curl requests)
      if (!origin) return callback(null, true);
      
      if (allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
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
      .setTitle('The Goal Kick API')
      .setDescription('API documentation for The Goal Kick - FC 25/26 Competitive League Platform')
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
