import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import * as fs from 'fs/promises';
import * as path from 'path';

@Injectable()
export class FileUploadService {
  constructor(private configService: ConfigService) {}

  async uploadImage(file: Express.Multer.File): Promise<string> {
    if (!file) {
      throw new BadRequestException('No file provided');
    }

    // Validate file type
    const allowedMimeTypes = ['image/png', 'image/jpeg', 'image/jpg'];
    if (!allowedMimeTypes.includes(file.mimetype)) {
      throw new BadRequestException('Invalid file type. Only PNG and JPG are allowed.');
    }

    // Validate file size
    const maxSize = this.configService.fileUpload.maxFileSize;
    if (file.size > maxSize) {
      throw new BadRequestException(`File size exceeds ${maxSize / 1024 / 1024}MB limit`);
    }

    // Generate unique filename
    const fileExtension = path.extname(file.originalname);
    const filename = `${uuidv4()}${fileExtension}`;
    const uploadDir = this.configService.fileUpload.uploadDest;

    // Ensure upload directory exists
    await fs.mkdir(uploadDir, { recursive: true });

    // Process and save image
    const filePath = path.join(uploadDir, filename);
    
    try {
      // Optimize image with Sharp
      await sharp(file.buffer)
        .resize(1920, 1080, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toFile(filePath);

      // Return relative path for storage in database
      return `/uploads/${filename}`;
    } catch (error) {
      throw new BadRequestException('Failed to process image');
    }
  }

  async deleteFile(filePath: string): Promise<void> {
    try {
      const fullPath = path.join(process.cwd(), filePath);
      await fs.unlink(fullPath);
    } catch (error) {
      // File might not exist, ignore error
    }
  }

  private validateImageFile(file: Express.Multer.File): void {
    if (!file) {
      throw new BadRequestException('No file provided');
    }
    const allowedMimeTypes = ['image/png', 'image/jpeg', 'image/jpg'];
    if (!allowedMimeTypes.includes(file.mimetype)) {
      throw new BadRequestException('Invalid file type. Only PNG and JPG are allowed.');
    }
    const maxSize = this.configService.fileUpload.maxFileSize;
    if (file.size > maxSize) {
      throw new BadRequestException(`File size exceeds ${maxSize / 1024 / 1024}MB limit`);
    }
  }

  private async processImageToBuffer(file: Express.Multer.File): Promise<Buffer> {
    return sharp(file.buffer)
      .resize(1920, 1080, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
  }

  private buildObjectKey(extension = '.jpg'): string {
    const date = new Date().toISOString().slice(0, 10);
    return `uploads/${date}/${uuidv4()}${extension}`;
  }

  async uploadToS3(file: Express.Multer.File): Promise<string> {
    this.validateImageFile(file);
    const aws = this.configService.aws;
    if (!aws.accessKeyId || !aws.secretAccessKey || !aws.region || !aws.s3Bucket) {
      throw new BadRequestException(
        'S3 not configured: set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION, AWS_S3_BUCKET',
      );
    }

    const key = this.buildObjectKey();
    const body = await this.processImageToBuffer(file);

    const client = new S3Client({
      region: aws.region,
      credentials: {
        accessKeyId: aws.accessKeyId,
        secretAccessKey: aws.secretAccessKey,
      },
    });

    await client.send(
      new PutObjectCommand({
        Bucket: aws.s3Bucket,
        Key: key,
        Body: body,
        ContentType: 'image/jpeg',
      }),
    );

    if (aws.s3PublicBaseUrl) {
      const base = aws.s3PublicBaseUrl.replace(/\/$/, '');
      return `${base}/${key}`;
    }
    return `/${key}`;
  }

  async uploadToR2(file: Express.Multer.File): Promise<string> {
    this.validateImageFile(file);
    const r2 = this.configService.cloudflareR2;
    if (!r2.accountId || !r2.accessKeyId || !r2.secretAccessKey || !r2.bucket) {
      throw new BadRequestException(
        'R2 not configured: set CLOUDFLARE_R2_ACCOUNT_ID, CLOUDFLARE_R2_ACCESS_KEY_ID, CLOUDFLARE_R2_SECRET_ACCESS_KEY, CLOUDFLARE_R2_BUCKET',
      );
    }

    const key = this.buildObjectKey();
    const body = await this.processImageToBuffer(file);

    const endpoint = `https://${r2.accountId}.r2.cloudflarestorage.com`;
    const client = new S3Client({
      region: 'auto',
      endpoint,
      credentials: {
        accessKeyId: r2.accessKeyId,
        secretAccessKey: r2.secretAccessKey,
      },
      forcePathStyle: true,
    });

    await client.send(
      new PutObjectCommand({
        Bucket: r2.bucket,
        Key: key,
        Body: body,
        ContentType: 'image/jpeg',
      }),
    );

    if (r2.publicBaseUrl) {
      const base = r2.publicBaseUrl.replace(/\/$/, '');
      return `${base}/${key}`;
    }
    return `/${key}`;
  }
}

