import { IsString, IsNumber, IsOptional, IsEnum, IsArray, IsBoolean, Min, Max, IsObject, ValidateNested, MaxLength, ArrayMaxSize, Matches, IsIn } from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { CONFIG_LIMITS } from './constants';

export function retainExplicitKeys<T extends object>(instance: T, rawSource: any): T {
  if (!instance || typeof instance !== 'object' || !rawSource || typeof rawSource !== 'object') {
    return instance;
  }
  const allowedKeys = new Set(Object.keys(rawSource));
  for (const key of Object.keys(instance)) {
    if (!allowedKeys.has(key)) {
      delete (instance as any)[key];
    }
  }
  return instance;
}

export class SingleSymbolConfig {
  @IsString()
  @MaxLength(20)
  @Matches(/^[a-zA-Z0-9_\-]*$/, { message: 'Symbol must contain only alphanumeric characters, underscores, or hyphens' })
  symbol: string = "";

  @IsBoolean()
  @IsOptional()
  enabled: boolean = true;

  @IsBoolean()
  @IsOptional()
  follow_schedule: boolean = true;

  @IsBoolean()
  @IsOptional()
  use_custom_config: boolean = false;

  @IsObject()
  @IsOptional()
  @ValidateNested()
  @Type(() => SessionConfig)
  @Transform(({ value, obj }) => retainExplicitKeys(value, obj?.custom_config))
  custom_config?: Partial<SessionConfig>;
}

export class TradingWindow {
  @IsString()
  @Matches(/^(?:[01]\d|2[0-3]):[0-5]\d$/, { message: 'Start time must be in HH:MM format (24-hour)' })
  start: string = "";

  @IsString()
  @Matches(/^(?:[01]\d|2[0-3]):[0-5]\d$/, { message: 'End time must be in HH:MM format (24-hour)' })
  end: string = "";
}

export class BacktestPresetConfig {
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(730)
  days?: number;

  @IsOptional()
  @IsNumber()
  @Min(10)
  @Max(100000000)
  starting_balance?: number;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  @Matches(/^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/, {
    message: 'backtest_config.scan_interval must be a valid Binance kline interval',
  })
  scan_interval?: string;

  @IsOptional()
  @IsBoolean()
  use_global_scanner?: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(50, { message: 'backtest_config.symbols cannot exceed 50 items' })
  @MaxLength(20, { each: true, message: 'backtest_config.symbols entry cannot exceed 20 characters' })
  @Matches(/^[a-zA-Z0-9_\-]{3,20}$/, {
    each: true,
    message: 'backtest_config.symbols entries must be valid uppercase/alphanumeric symbol names',
  })
  symbols?: string[];
}

export class SessionConfig {
  @IsBoolean()
  @IsOptional()
  paused?: boolean;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  @ArrayMaxSize(100)
  @MaxLength(100, { each: true })
  @Matches(/^[a-zA-Z0-9_ .\-()><=%+,\[\]/]*$/, { each: true, message: 'Paused strategies can only contain alphanumeric characters, spaces, underscores, dots, hyphens, slashes (/), and safe descriptive characters like (), ><=, %, +, ,, and []' })
  @Matches(/^(?!.*<[a-zA-Z!/])(?!.*\.\.)(?!.*\/\/).*$/, { each: true, message: 'Paused strategies cannot contain HTML tags or path-traversal sequences' })
  paused_strategies?: string[];

  @IsBoolean()
  @IsOptional()
  is_nominal_overshoot?: boolean;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  @Matches(/^[a-zA-Z0-9_ .\-()><=%+,\[\]/]*$/, { message: 'Strategy label can only contain alphanumeric characters, spaces, underscores, dots, hyphens, slashes (/), and safe descriptive characters like (), ><=, %, +, ,, and []' })
  @Matches(/^(?!.*<[a-zA-Z!/])(?!.*\.\.)(?!.*\/\/).*$/, { message: 'Strategy label cannot contain HTML tags or path-traversal sequences' })
  strategy_label?: string = "Momentum Strategy";

  @IsArray()
  @IsOptional()
  @ArrayMaxSize(CONFIG_LIMITS.MAX_VARIANTS)
  @ValidateNested({ each: true })
  @Type(() => SessionConfig)
  @Transform(({ value, obj }) => {
    if (!Array.isArray(value) || !Array.isArray(obj?.strategy_variants)) return value;
    return value.map((item, idx) => retainExplicitKeys(item, obj.strategy_variants[idx]));
  })
  strategy_variants?: Partial<SessionConfig>[] = [];

  @IsBoolean()
  @IsOptional()
  global_scanner_enabled: boolean = true;

  @IsBoolean()
  @IsOptional()
  smart_watchlist_enabled?: boolean = false;

  @IsNumber()
  @IsOptional()
  @Min(0.1)
  @Max(1.0)
  smart_watchlist_sensitivity?: number = 0.7;

  @IsArray()
  @IsOptional()
  @ArrayMaxSize(CONFIG_LIMITS.MAX_SINGLE_SYMBOL_MONITORS)
  @ValidateNested({ each: true })
  @Type(() => SingleSymbolConfig)
  single_symbol_configs: SingleSymbolConfig[] = [];

  @IsString()
  @IsOptional()
  @MaxLength(10)
  @Matches(/^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/, { message: 'scan_interval must be a valid Binance kline interval' })
  scan_interval: string = "5m";

  @IsNumber()
  @Min(1)
  @IsOptional()
  scan_lookback: number = 3;

  @IsNumber()
  @Min(1)
  @Max(50)
  @IsOptional()
  scanner_signal_depth?: number = 10;

  @IsNumber()
  @Min(CONFIG_LIMITS.SCAN_PCT_THRESHOLD_MIN)
  @IsOptional()
  scan_pct_threshold: number = 2.0;

  @IsNumber()
  @Min(0)
  @IsOptional()
  scan_min_volume_usdt?: number = 500000;

  @IsEnum(['interval', 'active_window'])
  @IsOptional()
  scan_mode?: 'interval' | 'active_window' = 'interval';

  @IsNumber()
  @Min(1)
  @IsOptional()
  scan_window_duration_sec?: number = 90;

  @IsNumber()
  @Min(1)
  @IsOptional()
  scan_check_interval_sec?: number = 5;

  @IsNumber()
  @Min(CONFIG_LIMITS.WATCHLIST_MIN)
  @Max(CONFIG_LIMITS.WATCHLIST_MAX)
  @IsOptional()
  watchlist_size: number = CONFIG_LIMITS.WATCHLIST_DEFAULT;

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  watchlist_offset?: number = 0;

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  watchlist_max_symbols?: number;

  @IsBoolean()
  @IsOptional()
  watchlist_auto_rotate?: boolean;

  @IsBoolean()
  @IsOptional()
  watchlist_locked?: boolean;

  @IsNumber()
  @Min(1)
  @Max(10080)
  @IsOptional()
  watchlist_rotate_interval_min?: number;

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  watchlist_min_score?: number;

  @IsNumber()
  @Min(0)
  @IsOptional()
  watchlist_last_rotated_ts?: number;

  @IsEnum(['htf_ema_cross', 'score', 'macd_div_conv'])
  @IsOptional()
  watchlist_rotate_mode?: 'htf_ema_cross' | 'score' | 'macd_div_conv' = 'score';

  @IsEnum(['non_stale', 'fresh_only', 'fresh_or_near', 'all'])
  @IsOptional()
  watchlist_htf_freshness_filter?: 'non_stale' | 'fresh_only' | 'fresh_or_near' | 'all' = 'non_stale';

  @IsEnum(['all', 'LONG', 'SHORT'])
  @IsOptional()
  watchlist_htf_direction_filter?: 'all' | 'LONG' | 'SHORT' = 'all';

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  watchlist_htf_min_score?: number = 55;

  @IsEnum(['volume', 'change_pct', 'loss_pct', 'abs_change_pct', 'macd_div_conv'])
  @IsOptional()
  discovery_mode?: 'volume' | 'change_pct' | 'loss_pct' | 'abs_change_pct' | 'macd_div_conv' = 'volume';

  // MACD Div/Conv Watchlist Ranking & Direction Following (Dynamic + Static)
  @IsBoolean()
  @IsOptional()
  macd_watchlist_ranking_enabled?: boolean = false;

  @IsString()
  @IsOptional()
  @MaxLength(10)
  @Matches(/^(default|1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d)$/, { message: 'macd_watchlist_interval must be a valid Binance kline interval or default' })
  macd_watchlist_interval?: string = 'default';

  @IsEnum(['all', 'both', 'regular', 'hidden', 'convergence'])
  @IsOptional()
  macd_watchlist_mode?: 'all' | 'both' | 'regular' | 'hidden' | 'convergence' = 'all';

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  macd_watchlist_min_score?: number = 55;

  @IsNumber()
  @Min(2)
  @Max(5)
  @IsOptional()
  macd_watchlist_pivot_window?: number = 3;

  @IsBoolean()
  @IsOptional()
  macd_watchlist_follow_direction?: boolean = true;

  @IsBoolean()
  @IsOptional()
  macd_watchlist_require_pattern?: boolean = false;

  // Optional Multi-Timeframe (15m / 1h / 4h) Momentum Sync & Correlation Guards
  @IsBoolean()
  @IsOptional()
  mtf_sync_candidate_filter_enabled?: boolean = false;

  @IsBoolean()
  @IsOptional()
  mtf_sync_skip_divergent?: boolean = true;

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  mtf_sync_min_score?: number = 50;

  @IsBoolean()
  @IsOptional()
  mtf_sync_entry_guard_enabled?: boolean = false;

  @IsEnum(['full_sync', 'partial_or_full'])
  @IsOptional()
  mtf_sync_entry_mode?: 'full_sync' | 'partial_or_full' = 'partial_or_full';

  @IsBoolean()
  @IsOptional()
  mtf_corr_risk_guard_enabled?: boolean = false;

  @IsNumber()
  @Min(0.3)
  @Max(0.98)
  @IsOptional()
  mtf_corr_max_overlap?: number = 0.75;

  @IsEnum(['both', 'long', 'short'])
  @IsOptional()
  entry_side?: 'both' | 'long' | 'short' = 'both';

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  @ArrayMaxSize(100)
  @MaxLength(20, { each: true })
  @Matches(/^[a-zA-Z0-9_\-]*$/, { each: true, message: 'Symbols must contain only alphanumeric characters, underscores, or hyphens' })
  excluded_symbols?: string[];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  @ArrayMaxSize(100)
  @MaxLength(20, { each: true })
  @Matches(/^[a-zA-Z0-9_\-]*$/, { each: true, message: 'Symbols must contain only alphanumeric characters, underscores, or hyphens' })
  symbols?: string[];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  @ArrayMaxSize(CONFIG_LIMITS.MAX_SIGNALS)
  @MaxLength(50, { each: true })
  @Matches(/^[a-zA-Z0-9_]*$/, { each: true, message: 'Signals must contain only alphanumeric characters and underscores' })
  enabled_signals?: string[] = ['momentum_pct'];

  @IsEnum(['any', 'all', 'combo'])
  @IsOptional()
  signal_logic?: 'any' | 'all' | 'combo' = 'all';

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  @ArrayMaxSize(CONFIG_LIMITS.MAX_SIGNALS)
  @MaxLength(50, { each: true })
  @Matches(/^[a-zA-Z0-9_]*$/, { each: true, message: 'Signals must contain only alphanumeric characters and underscores' })
  required_signals?: string[] = [];

  @IsObject()
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try { return JSON.parse(value); } catch (e) { return {}; }
    }
    return value === null ? undefined : value;
  })
  signal_params?: Record<string, any>;

  @IsEnum(['range', 'body', 'strict', 'close_range', 'close_body', 'soft_range', 'soft_body'])
  @IsOptional()
  engulfing_mode?: 'range' | 'body' | 'strict' | 'close_range' | 'close_body' | 'soft_range' | 'soft_body' = 'range';

  @IsEnum(['is_opportunity', 'after_opportunity'])
  @IsOptional()
  engulfing_timing?: 'is_opportunity' | 'after_opportunity' = 'is_opportunity';

  @IsBoolean()
  @IsOptional()
  engulfing_volume_confirm?: boolean = false;

  @IsNumber()
  @Min(1)
  @Max(20)
  @IsOptional()
  engulfing_lookback?: number = 1;

  @IsNumber()
  @Min(1)
  @Max(10)
  @IsOptional()
  engulfing_streak?: number = 1;

  @IsBoolean()
  @IsOptional()
  engulfing_sequential?: boolean = true;

  @IsBoolean()
  @IsOptional()
  engulfing_require_opposite?: boolean = true;

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  engulfing_max_expansion_pct?: number = 0;

  @IsNumber()
  @Min(2)
  @Max(200)
  @IsOptional()
  macd_pbc_trend_ema?: number = 50;

  @IsNumber()
  @Min(1)
  @Max(50)
  @IsOptional()
  macd_pbc_lookback?: number = 10;

  @IsNumber()
  @Min(1)
  @Max(50)
  @IsOptional()
  macd_pbc_max_continuation?: number = 2;

  @IsEnum(['all', 'both', 'regular', 'hidden', 'convergence'])
  @IsOptional()
  macd_div_mode?: 'all' | 'both' | 'regular' | 'hidden' | 'convergence' = 'all';

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  macd_div_min_score?: number = 65;

  @IsNumber()
  @Min(2)
  @Max(5)
  @IsOptional()
  macd_div_pivot_window?: number = 3;

  // HTF / Previous-Day Breakout Configuration
  @IsString()
  @IsOptional()
  @MaxLength(10)
  @Matches(/^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/, { message: 'htf_breakout_ref_timeframe must be a valid Binance kline interval' })
  htf_breakout_ref_timeframe?: string = "1d";

  @IsString()
  @IsOptional()
  @MaxLength(10)
  @Matches(/^(default|1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/, { message: 'htf_breakout_trigger_timeframe must be a valid Binance kline interval or default' })
  htf_breakout_trigger_timeframe?: string = "1h";

  @IsEnum(['close_break', 'closed_candle_confirm', 'wick_break'])
  @IsOptional()
  htf_breakout_mode?: 'close_break' | 'closed_candle_confirm' | 'wick_break' = 'close_break';

  @IsEnum(['high_low', 'open_close_body', 'close_only'])
  @IsOptional()
  htf_breakout_reference_level?: 'high_low' | 'open_close_body' | 'close_only' = 'high_low';

  @IsNumber()
  @Min(1)
  @Max(100)
  @IsOptional()
  htf_breakout_lookback?: number = 1;

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  htf_breakout_buffer_pct?: number = 0;

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  htf_breakout_max_expansion_pct?: number = 0;

  // Trigger Candle Exit Configuration
  @IsBoolean()
  @IsOptional()
  trigger_candle_exit_enabled?: boolean = false;

  @IsNumber()
  @Min(0)
  @Max(50)
  @IsOptional()
  trigger_candle_exit_n?: number = 0;

  @IsEnum(['prev_and_next', 'prev_only', 'next_only'])
  @IsOptional()
  trigger_candle_exit_offset_mode?: 'prev_and_next' | 'prev_only' | 'next_only' = 'prev_and_next';

  @IsEnum(['close', 'wick'])
  @IsOptional()
  trigger_candle_exit_mode?: 'close' | 'wick' = 'close';

  @IsString()
  @IsOptional()
  @MaxLength(10)
  @Matches(/^(default|1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/, { message: 'trigger_candle_exit_timeframe must be a valid Binance kline interval or default' })
  trigger_candle_exit_timeframe?: string = "default";

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  trigger_candle_exit_buffer_pct?: number = 0;

  // Stop Loss Configuration
  @IsEnum(['pct', 'lookback_low/high', 'engulfing_boundary', 'streak_extreme', 'trailing', 'supertrend', 'atr_swing'])
  @IsOptional()
  sl_type?: 'pct' | 'lookback_low/high' | 'engulfing_boundary' | 'streak_extreme' | 'trailing' | 'supertrend' | 'atr_swing' = "pct";

  @IsNumber()
  @Min(CONFIG_LIMITS.SL_DISTANCE_MIN)
  @Max(CONFIG_LIMITS.SL_DISTANCE_MAX)
  @IsOptional()
  sl_distance_pct?: number = CONFIG_LIMITS.SL_DISTANCE_DEFAULT;

  @IsNumber()
  @Min(0)
  @IsOptional()
  sl_lookback_period?: number = 5;

  @IsString()
  @IsOptional()
  @MaxLength(10)
  @Matches(/^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/, { message: 'sl_lookback_timeframe must be a valid Binance kline interval' })
  sl_lookback_timeframe?: string = "5m";

  @IsBoolean()
  @IsOptional()
  sl_include_forming_candle?: boolean = false;

  @IsNumber()
  @Min(0.1)
  @IsOptional()
  sl_pct_limit?: number = 1.0;

  @IsNumber()
  @Min(0.05)
  @IsOptional()
  sl_min_pct?: number = 0.3;

  @IsNumber()
  @Min(0.1)
  @IsOptional()
  sl_max_pct?: number = 3.0;

  @IsEnum(['clamp', 'reject'])
  @IsOptional()
  sl_out_of_bounds_action?: 'clamp' | 'reject' = 'clamp';

  @IsBoolean()
  @IsOptional()
  reject_entry_if_sl_exceeds_max?: boolean = true;

  // Optional ATR-Based Pullback Swing Stop Loss Parameters (used when sl_type === 'atr_swing')
  @IsNumber()
  @Min(2)
  @Max(100)
  @IsOptional()
  sl_atr_period?: number = 14;

  @IsNumber()
  @Min(0)
  @Max(3)
  @IsOptional()
  sl_atr_buffer_mult?: number = 0.2;

  @IsNumber()
  @Min(0.1)
  @Max(10)
  @IsOptional()
  sl_min_atr?: number = 1.2;

  @IsNumber()
  @Min(0.2)
  @Max(20)
  @IsOptional()
  sl_max_atr?: number = 2.5;

  // Optional MFE-Conditional Time Stop (disabled by default)
  @IsBoolean()
  @IsOptional()
  time_stop_enabled?: boolean = false;

  @IsNumber()
  @Min(1)
  @Max(200)
  @IsOptional()
  time_stop_candles?: number = 12;

  @IsNumber()
  @Min(0)
  @Max(5)
  @IsOptional()
  time_stop_min_mfe_r?: number = 0.5;

  @IsBoolean()
  @IsOptional()
  htf_ema_cross_boost_enabled?: boolean = true;

  @IsString()
  @IsOptional()
  @MaxLength(10)
  @Matches(/^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/, { message: 'htf_ema_cross_interval must be a valid Binance kline interval' })
  htf_ema_cross_interval?: string = "4h";

  @IsNumber()
  @Min(1)
  @Max(20)
  @IsOptional()
  htf_ema_cross_count?: number = 4;

  @IsNumber()
  @Min(2)
  @Max(200)
  @IsOptional()
  htf_ema_fast_period?: number = 9;

  @IsNumber()
  @Min(2)
  @Max(200)
  @IsOptional()
  htf_ema_slow_period?: number = 21;

  @IsNumber()
  @Min(0)
  @Max(50)
  @IsOptional()
  htf_ema_cross_max_boost?: number = 25.0;

  @IsNumber()
  @Min(0)
  @Max(10)
  @IsOptional()
  htf_ema_cross_rr_weight?: number = 1.5;

  @IsBoolean()
  @IsOptional()
  htf_ema_cross_prefer_fresh?: boolean = true;

  @IsNumber()
  @Min(2)
  @Max(30)
  @IsOptional()
  htf_ema_cross_max_bars?: number = 6;

  @IsBoolean()
  @IsOptional()
  htf_ema_cross_catalog_enabled?: boolean = false;

  @IsEnum(['fixed', 'exp_rr_seq', 'exp_rr_seq_switch'])
  @IsOptional()
  tp_mode?: 'fixed' | 'exp_rr_seq' | 'exp_rr_seq_switch' = 'fixed';

  @IsNumber()
  @Min(CONFIG_LIMITS.TP_RATIO_MIN)
  @IsOptional()
  tp_ratio?: number = CONFIG_LIMITS.TP_RATIO_DEFAULT;

  // Exponential RR Sequence for Profit Locking
  @IsArray()
  @IsNumber({}, { each: true })
  @IsOptional()
  @ArrayMaxSize(10)
  live_rr_sequence?: number[] = [1.0, 2.0, 4.0];

  @IsArray()
  @IsNumber({}, { each: true })
  @IsOptional()
  @ArrayMaxSize(10)
  exit_rr_sequence?: number[] = [0.0, 1.0, 2.0];

  // Dynamic RR Milestone Switch Options
  @IsNumber()
  @Min(0.1)
  @IsOptional()
  peak_rr_switch_threshold?: number = 5.0;

  @IsNumber()
  @Min(1)
  @IsOptional()
  peak_rr_switch_count?: number = 1;

  @IsNumber()
  @Min(0.1)
  @Max(CONFIG_LIMITS.SL_DISTANCE_MAX)
  @IsOptional()
  switched_sl_distance_pct?: number;

  @IsArray()
  @IsNumber({}, { each: true })
  @IsOptional()
  @ArrayMaxSize(10)
  switched_live_rr_sequence?: number[] = [1.0, 2.0, 3.0];

  @IsArray()
  @IsNumber({}, { each: true })
  @IsOptional()
  @ArrayMaxSize(10)
  switched_exit_rr_sequence?: number[] = [0.0, 1.0, 1.5];

  // Exit Signal Configuration - ANY exit signal fires close
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  @ArrayMaxSize(CONFIG_LIMITS.MAX_SIGNALS)
  @MaxLength(50, { each: true })
  @Matches(/^[a-zA-Z0-9_]*$/, { each: true, message: 'Signals must contain only alphanumeric characters and underscores' })
  exit_signals?: string[] = [];

  @IsEnum(['any', 'all', 'combo'])
  @IsOptional()
  exit_signal_logic?: 'any' | 'all' | 'combo' = 'any';

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  @ArrayMaxSize(CONFIG_LIMITS.MAX_SIGNALS)
  @MaxLength(50, { each: true })
  @Matches(/^[a-zA-Z0-9_]*$/, { each: true, message: 'Signals must contain only alphanumeric characters and underscores' })
  required_exit_signals?: string[] = [];

  @IsBoolean()
  @IsOptional()
  exit_signals_override_ratchet?: boolean = false;

  @IsObject()
  @IsOptional()
  exit_signal_delays?: Record<string, number | string> = {};

  @IsObject()
  @IsOptional()
  exit_signal_actions?: Record<string, 'close' | 'lock_sl'> = {};

  @IsObject()
  @IsOptional()
  signal_timeframes?: Record<string, string> = {};

  // Risk Management
  @IsNumber()
  @Min(CONFIG_LIMITS.RISK_PER_TRADE_MIN)
  @Max(CONFIG_LIMITS.RISK_PER_TRADE_MAX)
  @IsOptional()
  risk_pct_per_trade?: number = CONFIG_LIMITS.RISK_PER_TRADE_DEFAULT;

  @IsNumber()
  @Min(CONFIG_LIMITS.MAX_OPEN_TRADES_MIN)
  @IsOptional()
  max_open_trades?: number = CONFIG_LIMITS.MAX_OPEN_TRADES_DEFAULT;

  @IsNumber()
  @Min(1)
  @IsOptional()
  max_open_trades_per_symbol?: number = 1;

  @IsNumber()
  @Min(0)
  @IsOptional()
  max_trades_per_period?: number = 0;

  @IsNumber()
  @Min(1)
  @IsOptional()
  trades_period_min?: number = 60;

  @IsNumber()
  @Min(0)
  @IsOptional()
  max_trades_24h?: number = CONFIG_LIMITS.MAX_TRADES_24H_DEFAULT;

  @IsNumber()
  @Min(0)
  @IsOptional()
  min_trade_interval_min?: number = 0;

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  trades_jitter_pct?: number = 0;

  @IsBoolean()
  @IsOptional()
  trades_jitter_market_aware?: boolean = false;

  @IsBoolean()
  @IsOptional()
  frequency_shaping_enabled?: boolean = false;

  @IsBoolean()
  @IsOptional()
  frequency_tod_integration?: boolean = false;

  @IsNumber()
  @Min(CONFIG_LIMITS.MAX_TOTAL_RISK_MIN)
  @Max(CONFIG_LIMITS.MAX_TOTAL_RISK_MAX)
  @IsOptional()
  max_total_risk_pct?: number = CONFIG_LIMITS.MAX_TOTAL_RISK_DEFAULT;

  @IsString()
  @IsIn(['fixed', 'auto_edge', 'martingale', 'anti_martingale', 'cold_throttle', 'regime_scaler', 'fractional_kelly'])
  @IsOptional()
  risk_scaling_mode?: 'fixed' | 'auto_edge' | 'martingale' | 'anti_martingale' | 'cold_throttle' | 'regime_scaler' | 'fractional_kelly' = 'fixed';

  @IsBoolean()
  @IsOptional()
  adaptive_scale_max_total_risk?: boolean = true;

  @IsBoolean()
  @IsOptional()
  martingale_enabled?: boolean = false;

  @IsNumber()
  @Min(1.0)
  @Max(10.0)
  @IsOptional()
  martingale_multiplier?: number = 2.0;

  @IsNumber()
  @Min(CONFIG_LIMITS.RISK_PER_TRADE_MIN)
  @Max(CONFIG_LIMITS.RISK_PER_TRADE_MAX)
  @IsOptional()
  martingale_reset_threshold_pct?: number = 4.0;

  @IsNumber()
  @Min(1)
  @Max(20)
  @IsOptional()
  martingale_max_steps?: number = 3;

  @IsString()
  @IsIn(['restart', 'wait'])
  @IsOptional()
  martingale_post_reset_behavior?: 'restart' | 'wait' = 'wait';

  // Anti-Martingale (Win-Streak Compounding)
  @IsNumber()
  @Min(1.05)
  @Max(3.0)
  @IsOptional()
  anti_martingale_multiplier?: number = 1.35;

  @IsNumber()
  @Min(1)
  @Max(10)
  @IsOptional()
  anti_martingale_max_steps?: number = 3;

  @IsNumber()
  @Min(CONFIG_LIMITS.RISK_PER_TRADE_MIN)
  @Max(20.0)
  @IsOptional()
  anti_martingale_max_risk_pct?: number = 4.0;

  // Cold-Streak Throttle (Loss De-Escalation)
  @IsNumber()
  @Min(0.3)
  @Max(0.95)
  @IsOptional()
  cold_throttle_step_factor?: number = 0.75;

  @IsNumber()
  @Min(0.1)
  @Max(0.95)
  @IsOptional()
  cold_throttle_min_multiplier?: number = 0.35;

  @IsNumber()
  @Min(1)
  @Max(5)
  @IsOptional()
  cold_throttle_recovery_wins?: number = 2;

  // Rolling PF & Win Rate Regime Scaler
  @IsNumber()
  @Min(5)
  @Max(100)
  @IsOptional()
  regime_window_trades?: number = 20;

  @IsNumber()
  @Min(1.0)
  @Max(5.0)
  @IsOptional()
  regime_pf_boost_threshold?: number = 1.6;

  @IsNumber()
  @Min(0.2)
  @Max(2.0)
  @IsOptional()
  regime_pf_cut_threshold?: number = 1.0;

  @IsNumber()
  @Min(20)
  @Max(85)
  @IsOptional()
  regime_wr_boost_pct?: number = 50;

  @IsNumber()
  @Min(1.0)
  @Max(3.0)
  @IsOptional()
  regime_boost_multiplier?: number = 1.35;

  @IsNumber()
  @Min(0.1)
  @Max(1.0)
  @IsOptional()
  regime_throttle_multiplier?: number = 0.4;

  @IsNumber()
  @Min(CONFIG_LIMITS.RISK_PER_TRADE_MIN)
  @Max(20.0)
  @IsOptional()
  regime_max_risk_pct?: number = 4.0;

  // Fractional Kelly Criterion Sizing
  @IsNumber()
  @Min(0.05)
  @Max(1.0)
  @IsOptional()
  kelly_fraction?: number = 0.25;

  @IsNumber()
  @Min(10)
  @Max(200)
  @IsOptional()
  kelly_window_trades?: number = 30;

  @IsNumber()
  @Min(0.05)
  @Max(5.0)
  @IsOptional()
  kelly_min_risk_pct?: number = 0.25;

  @IsNumber()
  @Min(0.5)
  @Max(20.0)
  @IsOptional()
  kelly_max_risk_pct?: number = 4.0;

  @IsNumber()
  @Min(0)
  @IsOptional()
  total_sl_guard_usdt?: number = CONFIG_LIMITS.TOTAL_SL_GUARD_DEFAULT;

  @IsBoolean()
  @IsOptional()
  auto_scale_min_notional?: boolean = true;

  @IsNumber()
  @IsOptional()
  @Min(1.0)
  @Max(10.0)
  auto_scale_max_overshoot?: number = 3.0;

  @IsBoolean()
  @IsOptional()
  risk_hardening_enabled?: boolean = false;

  @IsNumber()
  @IsOptional()
  @Min(0.1)
  @Max(100.0)
  max_single_trade_risk_pct?: number = 20.0;

  // Balance & Mode Configuration
  @IsBoolean()
  @IsOptional()
  paper_mode?: boolean = true;

  @IsEnum(['paper', 'testnet', 'live', 'backtest'])
  @IsOptional()
  trading_mode?: 'paper' | 'testnet' | 'live' | 'backtest' = 'paper';

  @IsNumber()
  @Min(0)
  @IsOptional()
  paper_starting_balance?: number = CONFIG_LIMITS.PAPER_STARTING_BALANCE_DEFAULT;

  @IsNumber()
  @Min(0)
  @IsOptional()
  testnet_starting_balance?: number = 10000.0;

  @IsNumber()
  @Min(0)
  @IsOptional()
  live_starting_balance?: number = CONFIG_LIMITS.LIVE_STARTING_BALANCE_DEFAULT;

  // API & Monitoring
  @IsBoolean()
  @IsOptional()
  track_binance_rate_limits?: boolean = true;

  @IsBoolean()
  @IsOptional()
  telemetry_enabled?: boolean = true;

  @IsNumber()
  @Min(5)
  @Max(60)
  @IsOptional()
  rate_limit_warning_interval_min?: number = 5;

  // Schedule & Advanced Risk
  @IsArray()
  @IsOptional()
  @ArrayMaxSize(CONFIG_LIMITS.MAX_TRADING_WINDOWS)
  @ValidateNested({ each: true })
  @Type(() => TradingWindow)
  trading_windows?: TradingWindow[] = [];

  @IsBoolean()
  @IsOptional()
  risk_use_tod_stats?: boolean = false;

  @IsNumber()
  @IsOptional()
  tod_min_winrate?: number = 40.0;

  // Performance & Debug
  @IsNumber()
  @IsOptional()
  @Min(CONFIG_LIMITS.HOT_LOOP_MIN)
  hot_loop_interval_ms?: number = CONFIG_LIMITS.HOT_LOOP_DEFAULT;

  @IsNumber()
  @IsOptional()
  @Min(CONFIG_LIMITS.MAIN_LOOP_MIN)
  main_loop_interval_ms?: number = CONFIG_LIMITS.MAIN_LOOP_DEFAULT;

  @IsNumber()
  @IsOptional()
  @Min(CONFIG_LIMITS.LEVERAGE_MIN)
  @Max(CONFIG_LIMITS.LEVERAGE_MAX)
  leverage: number = CONFIG_LIMITS.LEVERAGE_DEFAULT;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(1)
  slippage_warning_threshold: number = CONFIG_LIMITS.SLIPPAGE_THRESHOLD_DEFAULT;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(CONFIG_LIMITS.SLIPPAGE_ABORT_MAX)
  slippage_abort_threshold: number = CONFIG_LIMITS.SLIPPAGE_ABORT_DEFAULT;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(50)
  max_fee_drag_pct?: number = 5;

  @IsBoolean()
  @IsOptional()
  debug_mode?: boolean = false;

  @IsEnum(['deep', 'light', 'adaptive'])
  @IsOptional()
  hibernation_mode?: 'deep' | 'light' | 'adaptive' = 'adaptive';

  @IsNumber()
  @Min(5)
  @Max(3600)
  @IsOptional()
  hibernation_grace_period_sec?: number = 30;

  @IsNumber()
  @IsOptional()
  @Min(CONFIG_LIMITS.TRAILING_GUARD_MIN)
  @Max(CONFIG_LIMITS.TRAILING_GUARD_MAX)
  trailing_guard_buffer_pct?: number = CONFIG_LIMITS.TRAILING_GUARD_DEFAULT;

  @IsEnum(['exchange', 'local', 'native'])
  @IsOptional()
  trailing_execution_mode?: 'exchange' | 'local' | 'native' = 'exchange';

  @IsBoolean()
  @IsOptional()
  trailing_stop_enabled?: boolean = false;

  @IsIn(['pct', 'rr'])
  @IsOptional()
  trailing_stop_type?: 'pct' | 'rr' = 'pct';

  @IsNumber()
  @IsOptional()
  @Min(0.1)
  @Max(10.0)
  trailing_stop_distance_pct?: number = 1.0;

  @IsNumber()
  @IsOptional()
  @Min(0.1)
  @Max(10.0)
  trailing_stop_rr?: number = 1.0;

  @IsNumber()
  @IsOptional()
  @Min(0.0)
  @Max(10.0)
  trailing_activation_rr?: number = 0.0;

  @IsBoolean()
  @IsOptional()
  knife_trailing_enabled?: boolean = true;

  @IsNumber()
  @IsOptional()
  @Min(0.1)
  @Max(10.0)
  knife_trailing_distance_pct?: number = 0.5;

  @IsNumber()
  @IsOptional()
  @Min(0.1)
  @Max(10.0)
  knife_auto_ratchet_be_rr?: number = 0.5;

  @IsNumber()
  @IsOptional()
  @Min(0.1)
  @Max(10.0)
  knife_auto_ratchet_lock_rr?: number = 1.0;

  @IsBoolean()
  @IsOptional()
  anti_whipsaw_allow_knife?: boolean = false;

  @IsBoolean()
  @IsOptional()
  anti_whipsaw_per_strategy?: boolean = true;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  @ArrayMaxSize(10)
  @Matches(/^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/, { each: true, message: 'anti_whipsaw_timeframes must be valid Binance kline intervals' })
  anti_whipsaw_timeframes?: string[];

  @IsString()
  @IsOptional()
  @Matches(/^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M|none)$/)
  anti_whipsaw_max_tf?: string = "4h";

  @IsNumber()
  @Min(0)
  @Max(20)
  @IsOptional()
  anti_whipsaw_candle_delay?: number = 1;

  @IsNumber()
  @Min(0)
  @Max(1440)
  @IsOptional()
  anti_whipsaw_tf_delay_min?: number = 0;

  @IsBoolean()
  @IsOptional()
  allow_knife_when_gated?: boolean = false;

  @IsBoolean()
  @IsOptional()
  auto_adjust_max_trades_enabled?: boolean = false;

  @IsNumber()
  @Min(1)
  @Max(20)
  @IsOptional()
  auto_adjust_max_trades_min?: number = 1;

  @IsNumber()
  @Min(1)
  @Max(50)
  @IsOptional()
  auto_adjust_max_trades_max?: number = 5;

  @IsNumber()
  @Min(1)
  @Max(5)
  @IsOptional()
  auto_adjust_max_trades_step?: number = 1;

  @IsBoolean()
  @IsOptional()
  force_risk_release?: boolean = false;

  @IsBoolean()
  @IsOptional()
  release_risk_on_est_pnl_be?: boolean = false;

  @IsEnum(['usdt', 'rr'])
  @IsOptional()
  release_risk_est_pnl_mode?: 'usdt' | 'rr' = 'usdt';

  @IsNumber()
  @Min(-100000)
  @Max(100000)
  @IsOptional()
  release_risk_est_pnl_min_usdt?: number = 0;

  @IsNumber()
  @Min(-1000)
  @Max(1000)
  @IsOptional()
  release_risk_est_pnl_min_rr?: number = 0;

  @IsNumber()
  @Min(1)
  @Max(365)
  @IsOptional()
  log_retention_days?: number = 7;

  @IsNumber()
  @Min(1)
  @Max(365)
  @IsOptional()
  trade_retention_days?: number = 30;

  // Kaufman Efficiency Ratio (ER) Chop/Trend Entry Filter & Ranking Preferences
  @IsBoolean()
  @IsOptional()
  er_filter_enabled?: boolean = false;

  @IsNumber()
  @Min(2)
  @Max(100)
  @IsOptional()
  er_filter_period?: number = 10;

  @IsNumber()
  @Min(0.05)
  @Max(0.95)
  @IsOptional()
  er_filter_min_threshold?: number = 0.30;

  @IsBoolean()
  @IsOptional()
  er_filter_directional?: boolean = false;

  @IsEnum(['completed', 'live'])
  @IsOptional()
  er_filter_mode?: 'completed' | 'live' = 'completed';

  @IsBoolean()
  @IsOptional()
  er_ranking_boost_enabled?: boolean = true;

  // Optional ER Regime Hysteresis (deadband between disable & enable thresholds)
  @IsBoolean()
  @IsOptional()
  er_hysteresis_enabled?: boolean = false;

  @IsNumber()
  @Min(0.01)
  @Max(0.90)
  @IsOptional()
  er_hysteresis_disable_threshold?: number = 0.25;

  // Optional Phase 2: Dynamic Scanner Hygiene Filters (default OFF / 0)
  @IsNumber()
  @Min(0)
  @Max(200)
  @IsOptional()
  watchlist_removal_buffer_rank?: number = 0;

  @IsNumber()
  @Min(0)
  @Max(5)
  @IsOptional()
  scan_max_spread_pct?: number = 0;

  @IsNumber()
  @Min(0)
  @Max(3650)
  @IsOptional()
  scan_min_listing_age_days?: number = 0;

  // Optional Phase 3: Weighted 100-Point Multi-Factor Signal Scoring & Min Entry Score Gate (default OFF)
  @IsBoolean()
  @IsOptional()
  signal_scoring_enabled?: boolean = false;

  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  signal_min_entry_score?: number = 75;

  @IsObject()
  @IsOptional()
  signal_score_weights?: {
    htf_trend?: number;
    regime_quality?: number;
    pullback_quality?: number;
    volume_confirm?: number;
    relative_momentum?: number;
    liquidity_quality?: number;
  };

  // Optional SL-Only Re-entry Cooldown (apply anti_whipsaw_candle_delay only after Stop-Loss exits)
  @IsBoolean()
  @IsOptional()
  anti_whipsaw_sl_only?: boolean = false;

  @IsObject()
  @IsOptional()
  scanner_weights?: {
    momentum: number;
    volatility: number;
    trend: number;
  } = {
    momentum: 0.5,
    volatility: 0.3,
    trend: 0.2
  };

  // Optional Preset Backtest Simulation Defaults (persisted with presets, ignored by live engine)
  @IsObject()
  @IsOptional()
  @ValidateNested()
  @Type(() => BacktestPresetConfig)
  backtest_config?: BacktestPresetConfig;
}
