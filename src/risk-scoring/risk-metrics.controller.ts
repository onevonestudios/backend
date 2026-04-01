import { Body, Controller, Get, Put, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { UserRole } from '@prisma/client';
import { RiskMetricsService } from './risk-metrics.service';
import { RiskThresholdService } from './risk-threshold.service';
import { FraudPatternService } from './fraud-pattern.service';
import { UpdateRiskThresholdDto } from './dto/update-risk-threshold.dto';
import { response } from '../common/utils/response.util';

@ApiTags('Anti-Cheat Metrics (Admin)')
@Controller('admin/anti-cheat')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
@ApiBearerAuth('JWT-auth')
export class RiskMetricsController {
  constructor(
    private readonly metricsService: RiskMetricsService,
    private readonly thresholdService: RiskThresholdService,
    private readonly fraudPatternService: FraudPatternService,
  ) {}

  @Get('metrics')
  @ApiOperation({ summary: 'Get anti-cheat system metrics' })
  async getMetrics(@Query('days') days?: string) {
    const windowDays = days ? parseInt(days, 10) : 30;
    const metrics = await this.metricsService.getMetrics(windowDays);
    return response(metrics, 'Metrics retrieved');
  }

  @Get('threshold/active')
  @ApiOperation({ summary: 'Get active risk threshold configuration (for admin editor)' })
  async getActiveThreshold() {
    const config = await this.thresholdService.getActiveConfigForAdmin();
    return response(config, 'Active risk threshold');
  }

  @Put('threshold')
  @ApiOperation({
    summary: 'Save risk thresholds (creates new version and activates it)',
  })
  async updateThreshold(@Body() dto: UpdateRiskThresholdDto) {
    const config = await this.thresholdService.replaceActiveConfig(dto);
    return response(config, 'Risk threshold updated');
  }

  @Get('thresholds')
  @ApiOperation({ summary: 'Get all risk threshold configurations' })
  async getThresholds() {
    const configs = await this.thresholdService.getConfigHistory();
    return response(configs, 'Threshold configs');
  }

  @Get('thresholds/:version/stats')
  @ApiOperation({ summary: 'Get outcome stats for a specific threshold version' })
  async getThresholdStats(@Query('version') version: string) {
    const stats = await this.thresholdService.getOutcomeStats(
      parseInt(version, 10),
    );
    return response(stats, 'Threshold stats');
  }

  @Get('fraud-patterns')
  @ApiOperation({ summary: 'Get current fraud pattern analysis' })
  async getFraudPatterns() {
    const [collusion, winTrading] = await Promise.all([
      this.fraudPatternService.detectCollusionPatterns(),
      this.fraudPatternService.detectWinTrading(),
    ]);
    return response({ collusion, winTrading }, 'Fraud patterns');
  }
}
