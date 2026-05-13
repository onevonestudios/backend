import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MATCH_ROOM_FEEDBACK_QUICK_TAGS } from '../match-room-feedback.constants';

const quickTagList = [...MATCH_ROOM_FEEDBACK_QUICK_TAGS] as string[];

export class SubmitMatchRoomFeedbackDto {
  @ApiProperty({ description: 'Match room id (cuid)' })
  @IsString()
  matchRoomId!: string;

  @ApiProperty({ minimum: 1, maximum: 5 })
  @IsInt()
  @Min(1)
  @Max(5)
  overallRating!: number;

  @ApiProperty({ description: '0–10 likelihood to recommend', minimum: 0, maximum: 10 })
  @IsInt()
  @Min(0)
  @Max(10)
  wouldRecommend!: number;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  whatWorked?: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  whatToImprove?: string;

  @ApiPropertyOptional({ type: [String], enum: MATCH_ROOM_FEEDBACK_QUICK_TAGS })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  @IsIn(quickTagList, { each: true })
  quickTags?: string[];
}
