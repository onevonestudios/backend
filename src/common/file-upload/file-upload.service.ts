import { Injectable, BadRequestException } from '@nestjs/common';
import { ConfigService } from '../../config/config.service';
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

  // Future: S3/R2 upload methods
  async uploadToS3(file: Express.Multer.File): Promise<string> {
    // TODO: Implement S3 upload
    throw new Error('S3 upload not implemented yet');
  }

  async uploadToR2(file: Express.Multer.File): Promise<string> {
    // TODO: Implement R2 upload
    throw new Error('R2 upload not implemented yet');
  }
}

