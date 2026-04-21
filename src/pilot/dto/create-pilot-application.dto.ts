import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

const PLATFORMS = ['ps5', 'xbox', 'pc'] as const;
const SKILL_LEVELS = ['beginner', 'intermediate', 'advanced', 'elite'] as const;
const PREFERRED_VERSIONS = ['fc25', 'fc26'] as const;

export type PilotPlatformInput = (typeof PLATFORMS)[number];
export type PilotSkillInput = (typeof SKILL_LEVELS)[number];
export type PilotPreferredVersionInput = (typeof PREFERRED_VERSIONS)[number];

export class CreatePilotApplicationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fullName!: string;

  @IsEmail()
  email!: string;

  @IsIn(PLATFORMS)
  platform!: PilotPlatformInput;

  @IsIn(PREFERRED_VERSIONS)
  preferredVersion!: PilotPreferredVersionInput;

  @IsIn(SKILL_LEVELS)
  skillLevel!: PilotSkillInput;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  gamertag!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  country!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  excitementNote?: string;

  @IsBoolean()
  agreedToTerms!: boolean;
}
