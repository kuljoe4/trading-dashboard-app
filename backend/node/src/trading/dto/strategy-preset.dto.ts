import { IsString, IsNotEmpty, IsObject, MaxLength, ValidateNested, Matches, IsOptional, IsBoolean } from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { SessionConfig, retainExplicitKeys } from '../../models/SessionConfig';

export class CreateStrategyPresetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Matches(/^[a-zA-Z0-9_\s.\-()><=%+,\[\]/]+$/, { message: 'Preset name can only contain alphanumeric characters, spaces, underscores, dots, hyphens, slashes (/), and safe descriptive characters like (), ><=, %, +, ,, and []' })
  @Matches(/^(?!.*<[a-zA-Z!/])(?!.*\.\.)(?!.*\/\/)(?!^\/).*$/, { message: 'Preset name cannot contain HTML tags or path-traversal sequences' })
  name: string;

  @IsObject()
  @IsNotEmpty()
  @ValidateNested()
  @Type(() => SessionConfig)
  config: SessionConfig;

  @IsOptional()
  @IsBoolean()
  overwrite?: boolean;
}

export class UpdateStrategyPresetDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Matches(/^[a-zA-Z0-9_\s.\-()><=%+,\[\]/]+$/, { message: 'Preset name can only contain alphanumeric characters, spaces, underscores, dots, hyphens, slashes (/), and safe descriptive characters like (), ><=, %, +, ,, and []' })
  @Matches(/^(?!.*<[a-zA-Z!/])(?!.*\.\.)(?!.*\/\/)(?!^\/).*$/, { message: 'Preset name cannot contain HTML tags or path-traversal sequences' })
  name: string;

  @IsObject()
  @IsNotEmpty()
  @ValidateNested()
  @Type(() => SessionConfig)
  config: SessionConfig;
}

export class PatchStrategyPresetDto {
  @IsObject()
  @IsNotEmpty()
  @ValidateNested()
  @Type(() => SessionConfig)
  @Transform(({ value, obj }) => retainExplicitKeys(value, obj?.config))
  config: Partial<SessionConfig>;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100, { message: 'Target strategy label cannot exceed 100 characters' })
  @Matches(/^[a-zA-Z0-9_\s.\-()><=%+,\[\]/]*$/, {
    message: 'Target strategy label can only contain alphanumeric characters, spaces, underscores, dots, hyphens, slashes (/), and safe descriptive characters like (), ><=, %, +, ,, and []',
  })
  @Matches(/^(?!.*<[a-zA-Z!/])(?!.*\.\.)(?!.*\/\/).*$/, {
    message: 'Target strategy label cannot contain HTML tags or path-traversal sequences',
  })
  target_strategy_label?: string;
}
