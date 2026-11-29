import {
  IsOptional,
  IsBoolean,
  IsString,
  ValidateNested,
  IsUUID,
  IsNotEmpty,
  IsObject,
  IsArray,
  IsNumber,
  ArrayMaxSize,
  MaxLength,
  Matches,
  Min,
  Max,
} from "class-validator";
import { Type, Transform } from "class-transformer";
import { SessionConfig, retainExplicitKeys } from "../../models/SessionConfig";

export class StartSessionDto {
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SessionConfig)
  config?: SessionConfig;

  @IsOptional()
  @IsBoolean()
  paper_mode?: boolean;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @IsUUID()
  sessionId?: string;
}

export class PauseSessionDto {
  @IsBoolean()
  @IsNotEmpty()
  paused: boolean;
}

export class UpdateSessionDto {
  @IsObject()
  @IsNotEmpty()
  @ValidateNested()
  @Type(() => SessionConfig)
  @Transform(({ value, obj }) => retainExplicitKeys(value, obj?.config))
  config: SessionConfig;

  @IsOptional()
  @IsBoolean()
  patch?: boolean;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100, { message: "Target strategy label cannot exceed 100 characters" })
  @Matches(/^[a-zA-Z0-9_\s.\-()><=%+,\[\]]*$/, {
    message:
      "Target strategy label can only contain alphanumeric characters, spaces, underscores, dots, hyphens, and safe descriptive characters like (), ><=, %, +, ,, and []",
  })
  @Matches(/^(?!.*<[a-zA-Z!/]).*$/, {
    message: "Target strategy label cannot contain HTML tags or tag-like structures",
  })
  target_strategy_label?: string;
}

export class AdoptPositionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20, { message: "Symbol cannot exceed 20 characters" })
  @Matches(/^[A-Z0-9]{3,20}$/, {
    message:
      "Symbol must be a valid uppercase alphanumeric string between 3 and 20 characters",
  })
  symbol: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100, { message: "Strategy label cannot exceed 100 characters" })
  @Matches(/^[a-zA-Z0-9_\s.\-()><=%+,\[\]]*$/, {
    message:
      "Strategy label can only contain alphanumeric characters, spaces, underscores, dots, hyphens, and safe descriptive characters like (), ><=, %, +, ,, and []",
  })
  @Matches(/^(?!.*<[a-zA-Z!/]).*$/, {
    message: "Strategy label cannot contain HTML tags or tag-like structures",
  })
  strategyLabel: string;

  @IsOptional()
  @IsNumber()
  @Min(0.000001, { message: "Initial SL must be a positive number" })
  @Max(100000000, { message: "Initial SL cannot exceed 100,000,000" })
  initialSl?: number;

  @IsOptional()
  @IsNumber()
  @Min(0.000001, { message: "Current SL must be a positive number" })
  @Max(100000000, { message: "Current SL cannot exceed 100,000,000" })
  currentSl?: number;
}

export class BackfillKlinesDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(20, { message: "Symbol cannot exceed 20 characters" })
  @Matches(/^[A-Z0-9]{3,20}$/, {
    message: "Symbol must be a valid uppercase alphanumeric string between 3 and 20 characters",
  })
  symbol: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(10, { message: "Interval cannot exceed 10 characters" })
  @Matches(/^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/, {
    message: "Interval must be a valid candlestick timeframe (e.g. 1m, 5m, 1h, 4h, 1d)",
  })
  interval: string;
}

export class UpdateTradeConfigDto {
  @IsOptional()
  @IsNumber()
  @Min(0.000001, { message: "Stop loss must be a positive number" })
  @Max(100000000, { message: "Current SL cannot exceed 100,000,000" })
  current_sl?: number;

  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  @Min(0, { each: true, message: "live_rr_sequence elements must be non-negative" })
  @Max(100, { each: true, message: "live_rr_sequence elements cannot exceed 100" })
  @ArrayMaxSize(10, { message: "live_rr_sequence cannot exceed 10 elements" })
  live_rr_sequence?: number[];

  @IsOptional()
  @IsArray()
  @IsNumber({}, { each: true })
  @Min(0, { each: true, message: "exit_rr_sequence elements must be non-negative" })
  @Max(100, { each: true, message: "exit_rr_sequence elements cannot exceed 100" })
  @ArrayMaxSize(10, { message: "exit_rr_sequence cannot exceed 10 elements" })
  exit_rr_sequence?: number[];

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SessionConfig)
  @Transform(({ value, obj }) => retainExplicitKeys(value, obj?.strategy_config))
  strategy_config?: SessionConfig;
}
