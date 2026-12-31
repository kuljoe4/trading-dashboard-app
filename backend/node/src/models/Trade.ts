export class Trade {
  id: string = '';

  symbol: string = '';

  direction: 'LONG' | 'SHORT' = 'LONG';

  entry_price: number = 0;

  qty: number = 0;

  /** @deprecated Use qty */
  quantity?: number;

  /** @deprecated Legacy funding tracking */
  _last_funding_delta?: number;

  initial_sl: number = 0;

  current_sl: number = 0;

  sl_price?: number;

  est_pnl_to_realize?: number;

  max_rr_achieved: number = 0;

  min_rr_achieved?: number = 0;

  time_to_mae_ms?: number | null;

  time_to_mfe_ms?: number | null;

  exit_rr?: number = 0;

  rr_sequence_index: number = -1;

  entry_ts?: Date;

  tp?: number | null = 0;

  pnl: number = 0;

  realized_fee: number = 0;

  funding_fee: number = 0;

  risk_usdt: number = 0;

  risk_lock_reason?: string;

  initial_risk_usdt?: number | null;

  status: 'OPEN' | 'CLOSED' | 'CLOSED_SL' | 'CLOSED_TP' | 'CLOSED_SIGNAL' | 'CLOSED_ORPHANED' | 'ENTRY_FAILED' | 'CANCELLED' | 'REJECTED' = 'OPEN';

  exit_ts?: Date;

  exit_price?: number;

  mark_price?: number;

  last_price?: number;

  exit_reason?: string;

  exit_signal_type?: string;

  exit_signal_reason?: string;

  exit_signals_status?: Record<string, {
    fired: boolean;
    active: boolean;
    remaining_delay: number;
    config_delay?: number | string;
    label: string;
    value: number;
    threshold: number;
    unit: string;
    description?: string;
    insufficientData?: boolean;
    threshold_is_price?: boolean;
    warmup_candles?: number;
    required_warmup?: number;
    warmup_tf?: string;
    is_warming_up?: boolean;
  }>;

  entry_signal_type?: string;

  entry_reason?: string;

  entry_signal_reason?: string;

  entry_signal_confidence = 0;

  entry_signal_snapshot?: Record<string, any>;

  active_trade_events?: {
    timestamp: string;
    level: 'info' | 'warn' | 'error';
    type: string;
    message: string;
    details?: Record<string, any>;
  }[];

  sl_adjustments?: {
    timestamp: string;
    prev_sl: number;
    new_sl: number;
    reason: string;
    milestone_index: number;
    max_rr_achieved?: number;
    adaptive?: boolean;
  }[];

  pnl_pct?: number;

  entry_daily_change_pct?: number;

  binance_order_id?: string;

  binance_close_order_id?: string;

  binance_stop_order_id?: string;

  binance_stop_order_type?: 'standard' | 'algo' | 'native_trailing';

  close_attempts?: number;

  last_close_attempt_ts?: number;

  close_blocked?: boolean;

  sessionId?: string;

  strategy_label?: string;

  strategy_config?: Partial<import('./SessionConfig').SessionConfig>;

  live_rr_sequence?: number[];

  exit_rr_sequence?: number[];

  is_reconciliation?: boolean;

  is_knife?: boolean;

  is_martingale?: boolean;

  martingale_multiplier?: number;

  martingale_step?: number;

  martingale_threshold_reset?: boolean;

  risk_scaling_mode?: 'fixed' | 'auto_edge' | 'martingale' | 'anti_martingale' | 'cold_throttle' | 'regime_scaler' | 'fractional_kelly';

  risk_multiplier?: number;

  risk_step?: number;

  regime_state?: 'neutral' | 'boost' | 'throttle' | 'reset';

  illiquid_blocked?: boolean;

  trigger_candle_low?: number;

  trigger_candle_high?: number;

  trigger_candle_open?: number;

  trigger_candle_close?: number;

  trigger_candle_time?: number;

  trigger_candle_timeframe?: string;

  _sig_json?: string;

  updated_at?: Date;
}
