import {
  Controller,
  Get,
  Post,
  Put,
  Param,
  Body,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiConsumes, ApiBody } from '@nestjs/swagger';
import { SkillVerificationService } from './skill-verification.service';
import { SubmitVerificationDto } from './dto/submit-verification.dto';
import { ReviewVerificationDto } from './dto/review-verification.dto';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole } from '@prisma/client';

@ApiTags('Skill Verification')
@Controller('skill-verification')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('JWT-auth')
export class SkillVerificationController {
  constructor(private readonly skillVerificationService: SkillVerificationService) {}

  @Post('submit')
  @UseInterceptors(FileInterceptor('screenshot'))
  @ApiOperation({ summary: 'Submit skill verification screenshot' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        screenshot: {
          type: 'string',
          format: 'binary',
        },
        gameVersion: {
          type: 'string',
          enum: ['FC25', 'FC26'],
        },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Verification submitted successfully' })
  async submitVerification(
    @CurrentUser() user: any,
    @Body() submitVerificationDto: SubmitVerificationDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.skillVerificationService.submitVerification(
      user.id,
      submitVerificationDto,
      file,
    );
  }

  @Get('me')
  @ApiOperation({ summary: 'Get my skill verifications' })
  @ApiResponse({ status: 200, description: 'Verifications retrieved successfully' })
  async getMyVerifications(@CurrentUser() user: any) {
    return this.skillVerificationService.getMyVerifications(user.id);
  }

  @Get('pending')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Get pending verifications (Admin only)' })
  @ApiResponse({ status: 200, description: 'Pending verifications retrieved successfully' })
  async getPendingVerifications() {
    return this.skillVerificationService.getPendingVerifications();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get verification by ID' })
  @ApiResponse({ status: 200, description: 'Verification retrieved successfully' })
  async getVerificationById(@Param('id') id: string) {
    return this.skillVerificationService.getVerificationById(id);
  }

  @Put(':id/review')
  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiOperation({ summary: 'Review verification (Admin only)' })
  @ApiResponse({ status: 200, description: 'Verification reviewed successfully' })
  async reviewVerification(
    @Param('id') id: string,
    @CurrentUser() reviewer: any,
    @Body() reviewVerificationDto: ReviewVerificationDto,
  ) {
    return this.skillVerificationService.reviewVerification(
      id,
      reviewer.id,
      reviewVerificationDto,
    );
  }
}

