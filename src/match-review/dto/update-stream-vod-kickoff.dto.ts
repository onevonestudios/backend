import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min, ValidateIf } from 'class-validator';

export class UpdateStreamVodKickoffDto {
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Seconds from VOD t=0 to match kickoff. Send null to clear override (next VOD run uses scan/API).',
  })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsInt()
  @Min(0)
  @Max(86_400)
  vodKickoffOffsetOverrideSec?: number | null;
}
