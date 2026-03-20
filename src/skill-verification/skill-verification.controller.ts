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
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { RequirePermissions } from '../common/decorators/permissions.decorator';
import { Permission } from '../common/permissions/permission.enum';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserRole } from '@prisma/client';
import { response } from '../common/utils/response.util';
import { ApiResponse as ApiResponseInterface } from '../common/interfaces/api-response.interface';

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
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.skillVerificationService.submitVerification(
      user.id,
      submitVerificationDto,
      file,
    );
    return response(result, 'Verification submitted successfully');
  }

  @Get('me')
  @ApiOperation({ summary: 'Get my skill verifications' })
  @ApiResponse({ status: 200, description: 'Verifications retrieved successfully' })
  async getMyVerifications(@CurrentUser() user: any): Promise<ApiResponseInterface<any>> {
    const result = await this.skillVerificationService.getMyVerifications(user.id);
    return response(result, 'Verifications retrieved successfully');
  }

  @Get('pending')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_SKILL_VERIFICATION)
  @ApiOperation({ summary: 'Get pending verifications (Admin only)' })
  @ApiResponse({ status: 200, description: 'Pending verifications retrieved successfully' })
  async getPendingVerifications(): Promise<ApiResponseInterface<any>> {
    const result = await this.skillVerificationService.getPendingVerifications();
    return response(result, 'Pending verifications retrieved successfully');
  }

  @Get('processed-today-count')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.VIEW_SKILL_VERIFICATION)
  @ApiOperation({ summary: 'Count verifications you processed today (Admin only)' })
  @ApiResponse({ status: 200, description: 'Count retrieved successfully' })
  async getProcessedTodayCount(@CurrentUser() reviewer: any): Promise<ApiResponseInterface<{ count: number }>> {
    const count = await this.skillVerificationService.countProcessedTodayByReviewer(reviewer.id);
    return response({ count }, 'Processed today count retrieved successfully');
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get verification by ID' })
  @ApiResponse({ status: 200, description: 'Verification retrieved successfully' })
  async getVerificationById(@Param('id') id: string): Promise<ApiResponseInterface<any>> {
    const result = await this.skillVerificationService.getVerificationById(id);
    return response(result, 'Verification retrieved successfully');
  }

  @Put(':id/review')
  @UseGuards(RolesGuard, PermissionsGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @RequirePermissions(Permission.REVIEW_SKILL_VERIFICATION)
  @ApiOperation({ summary: 'Review verification (Admin only)' })
  @ApiResponse({ status: 200, description: 'Verification reviewed successfully' })
  async reviewVerification(
    @Param('id') id: string,
    @CurrentUser() reviewer: any,
    @Body() reviewVerificationDto: ReviewVerificationDto,
  ): Promise<ApiResponseInterface<any>> {
    const result = await this.skillVerificationService.reviewVerification(
      id,
      reviewer.id,
      reviewVerificationDto,
    );
    return response(result, 'Verification reviewed successfully');
  }
}

