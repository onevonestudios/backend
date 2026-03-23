import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';

@Injectable()
export class FileUploadService {
  constructor(private configService: ConfigService) {}

  private get s3Bucket(): string {
    return this.configService.aws.s3Bucket || 'onevonestudios';
  }

  private get s3Prefix(): string {
    const nodeEnv = this.configService.app.nodeEnv;
    return nodeEnv === 'production' ? 'prod' : 'dev';
  }

  async uploadImage(file: Express.Multer.File): Promise<string> {
    this.validateImageFile(file);
    const aws = this.configService.aws;
    if (!aws.accessKeyId || !aws.secretAccessKey || !aws.region) {
      throw new BadRequestException(
        'S3 not configured: set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION',
      );
    }

    const bucket = this.s3Bucket;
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
        Bucket: bucket,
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

  /** True if URL is under our configured S3 or R2 public base (user uploads). */
  isHostedInOurStorage(url: string): boolean {
    if (!url?.startsWith('http')) return false;
    const aws = this.configService.aws;
    const r2 = this.configService.cloudflareR2;
    const u = url.replace(/\/$/, '');
    if (aws.s3PublicBaseUrl) {
      const base = aws.s3PublicBaseUrl.replace(/\/$/, '');
      if (u.startsWith(base)) return true;
    }
    if (r2.publicBaseUrl) {
      const base = r2.publicBaseUrl.replace(/\/$/, '');
      if (u.startsWith(base)) return true;
    }
    return false;
  }

  async deleteFile(filePath: string): Promise<void> {
    if (!filePath) return;
    const aws = this.configService.aws;

    // If it's an S3 URL (from our public base or standard S3), delete from S3
    if (filePath.startsWith('http') && aws.accessKeyId && aws.secretAccessKey && aws.region) {
      try {
        const key = this.extractS3KeyFromUrl(filePath);
        if (key) {
          const client = new S3Client({
            region: aws.region,
            credentials: {
              accessKeyId: aws.accessKeyId,
              secretAccessKey: aws.secretAccessKey,
            },
          });
          await client.send(
            new DeleteObjectCommand({ Bucket: this.s3Bucket, Key: key }),
          );
        }
      } catch {
        // Ignore delete errors
      }
      return;
    }

    // Legacy local path - no-op (files are in S3 now, local cleanup not needed)
  }

  private extractS3KeyFromUrl(url: string): string | null {
    try {
      const parsed = new URL(url);
      const pathname = parsed.pathname.replace(/^\//, '');
      // Path format: dev/uploads/date/uuid.jpg or prod/uploads/date/uuid.jpg
      if (pathname.startsWith('dev/') || pathname.startsWith('prod/')) {
        return pathname;
      }
      // URL might be bucket.s3.region.amazonaws.com/dev/uploads/...
      const parts = pathname.split('/');
      const devOrProd = parts.find((p) => p === 'dev' || p === 'prod');
      if (devOrProd) {
        const idx = parts.indexOf(devOrProd);
        return parts.slice(idx).join('/');
      }
      return pathname || null;
    } catch {
      return null;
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

  private async processAvatarToBuffer(file: Express.Multer.File): Promise<Buffer> {
    const size = 512;
    return sharp(file.buffer)
      .resize(size, size, { fit: 'cover', position: 'centre' })
      .jpeg({ quality: 88 })
      .toBuffer();
  }

  private buildObjectKey(extension = '.jpg'): string {
    const date = new Date().toISOString().slice(0, 10);
    return `${this.s3Prefix}/uploads/${date}/${uuidv4()}${extension}`;
  }

  private buildAvatarObjectKey(extension = '.jpg'): string {
    const date = new Date().toISOString().slice(0, 10);
    return `${this.s3Prefix}/avatars/${date}/${uuidv4()}${extension}`;
  }

  /** Same storage strategy as {@link uploadImage} (AWS S3), square 512px JPEG under `avatars/`. */
  async uploadAvatar(file: Express.Multer.File): Promise<string> {
    this.validateImageFile(file);
    const aws = this.configService.aws;
    if (!aws.accessKeyId || !aws.secretAccessKey || !aws.region) {
      throw new BadRequestException(
        'S3 not configured: set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION',
      );
    }

    const bucket = this.s3Bucket;
    const key = this.buildAvatarObjectKey();
    const body = await this.processAvatarToBuffer(file);

    const client = new S3Client({
      region: aws.region,
      credentials: {
        accessKeyId: aws.accessKeyId,
        secretAccessKey: aws.secretAccessKey,
      },
    });

    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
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

