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
  @Matches(/^[a-zA-Z0-9_\s.\-()><=%+,\[\]/]*$/, {
    message:
      "Target strategy label can only contain alphanumeric characters, spaces, underscores, dots, hyphens, slashes (/), and safe descriptive characters like (), ><=, %, +, ,, and []",
  })
  @Matches(/^(?!.*<[a-zA-Z!/])(?!.*\.\.)(?!.*\/\/).*$/, {
    message: "Target strategy label cannot contain HTML tags or path-traversal sequences",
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
  @Matches(/^[a-zA-Z0-9_\s.\-()><=%+,\[\]/]*$/, {
    message:
      "Strategy label can only contain alphanumeric characters, spaces, underscores, dots, hyphens, slashes (/), and safe descriptive characters like (), ><=, %, +, ,, and []",
  })
  @Matches(/^(?!.*<[a-zA-Z!/])(?!.*\.\.)(?!.*\/\/).*$/, {
    message: "Strategy label cannot contain HTML tags or path-traversal sequences",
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

export class PromotionMetricsSnapshotDto {
  @IsOptional()
  @IsNumber()
  @Min(-1000000000)
  @Max(1000000000)
  net_pnl?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  win_rate?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  profit_factor?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000000)
  trades_count?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000000)
  wins?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000000)
  losses?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000000)
  scratches?: number;

  @IsOptional()
  @IsNumber()
  @Min(-1000)
  @Max(1000)
  avg_r?: number | null;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000000000)
  gross_profit?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000000000)
  gross_loss?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(1000)
  rank?: number;
}

export class ConfigDiffItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(/^[a-zA-Z0-9_.\-]+$/, { message: "field contains unsupported characters" })
  field: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(/^(?!.*<[a-zA-Z!/]).*$/, { message: "label cannot contain HTML tags" })
  label: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^(risk|exit|signals|scope)$/, { message: "category must be risk, exit, signals, or scope" })
  category: "risk" | "exit" | "signals" | "scope";

  @IsString()
  @MaxLength(80)
  @Matches(/^(?!.*<[a-zA-Z!/]).*$/, { message: "before cannot contain HTML tags" })
  before: string;

  @IsString()
  @MaxLength(80)
  @Matches(/^(?!.*<[a-zA-Z!/]).*$/, { message: "after cannot contain HTML tags" })
  after: string;
}

export class CreatePromotionEventDto {
  @IsString()
  @IsNotEmpty()
  @Matches(/^(promote|demote|config_change)$/, {
    message: "action must be 'promote', 'demote', or 'config_change'",
  })
  action: "promote" | "demote" | "config_change";

  @IsString()
  @IsNotEmpty()
  @MaxLength(100, { message: "strategy_label cannot exceed 100 characters" })
  @Matches(/^[a-zA-Z0-9_\s.\-()><=%+,\[\]/]*$/, {
    message: "strategy_label contains unsupported characters",
  })
  @Matches(/^(?!.*<[a-zA-Z!/]).*$/, {
    message: "strategy_label cannot contain HTML tags",
  })
  strategy_label: string;

  @IsString()
  @IsNotEmpty()
  @Matches(/^(paper|testnet|live)$/, { message: "mode must be paper, testnet, or live" })
  mode: "paper" | "testnet" | "live";

  @IsOptional()
  @IsNumber()
  @Min(0.05)
  @Max(10)
  multiplier?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  prev_risk_pct_per_trade?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  next_risk_pct_per_trade?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  prev_max_total_risk_pct?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  next_max_total_risk_pct?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  prev_concurrent_slots?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1000)
  next_concurrent_slots?: number;

  @IsOptional()
  @IsBoolean()
  paused_strategy?: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  @ArrayMaxSize(6)
  applied_targets?: string[];

  @IsOptional()
  @IsString()
  @Matches(/^(history|presets_modal|config_modal|session_update|manual)$/)
  source?: "history" | "presets_modal" | "config_modal" | "session_update" | "manual";

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(365)
  window_days?: number;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  @Matches(/^(?!.*<[a-zA-Z!/]).*$/, {
    message: "note cannot contain HTML tags",
  })
  note?: string;

  @IsOptional()
  @IsNumber()
  @Min(1577836800000) // 2020-01-01
  @Max(4102444800000) // 2100-01-01
  timestamp?: number;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(1000)
  edit_count?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @Matches(/^(risk|exit|signals|scope)$/, { each: true })
  @ArrayMaxSize(6)
  categories?: Array<"risk" | "exit" | "signals" | "scope">;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ConfigDiffItemDto)
  changes?: ConfigDiffItemDto[];

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => PromotionMetricsSnapshotDto)
  metrics?: PromotionMetricsSnapshotDto;
}
