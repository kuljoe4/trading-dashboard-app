import { test, describe } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatSignalLabel,
  getSignalParamsSummary,
  getStrategyRulesDiagnostics,
  buildStrategyNarrative,
  formatDiagnosticDetailEntry,
  formatDecisionLogsForCopy,
  isStage3BlockActive,
} from '../utils/strategyDiagnostics.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('Strategy Diagnostics & UX Clarity', () => {
  test('getSignalParamsSummary resolves signal parameters and timeframes including suffixed variants', () => {
    const config = {
      scan_interval: '5m',
      signal_timeframes: {
        ema_dual_close: '15m',
        htf_breakout: 'default',
        supertrend_2: '1h',
        trigger_candle_exit: '15m',
      },
      exit_signal_delays: {
        macd_fade: 120,
      },
      exit_signal_actions: {
        macd_fade: 'lock_sl',
      },
      signal_params: {
        entry_ema_fast: 12,
        entry_ema_slow: 26,
        ema_dual_macd_filter: true,
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9,
        htf_breakout_ref_timeframe: '1d',
        htf_breakout_trigger_timeframe: '1h',
        htf_breakout_mode: 'close_break',
        htf_breakout_reference_level: 'high_low',
        htf_breakout_lookback: 2,
        htf_breakout_max_expansion_pct: 1.5,
        supertrend_2_period: 14,
        supertrend_2_multiplier: 2.5,
        supertrend_2_mode: 'crossover',
        trigger_candle_exit_n: 1,
        trigger_candle_exit_offset_mode: 'prev_only',
        trigger_candle_exit_mode: 'wick',
      },
    };

    const emaSummary = getSignalParamsSummary(config, 'ema_dual_close', 'entry');
    assert.strictEqual(emaSummary.timeframe, '15m');
    assert.ok(emaSummary.paramsText.includes('EMA 12/26'));
    assert.ok(emaSummary.paramsText.includes('MACD Filter(12/26/9)'));

    const htfSummary = getSignalParamsSummary(config, 'htf_breakout', 'entry');
    assert.strictEqual(htfSummary.timeframe, '1d→1h');
    assert.ok(htfSummary.paramsText.includes('close_break'));
    assert.ok(htfSummary.paramsText.includes('MaxExp≤1.5%Ref'));

    const st2Summary = getSignalParamsSummary(config, 'supertrend_2', 'entry');
    assert.strictEqual(formatSignalLabel('supertrend_2'), 'Supertrend #2');
    assert.strictEqual(st2Summary.timeframe, '1h');
    assert.ok(st2Summary.paramsText.includes('ATR(14)×2.5'));
    assert.ok(st2Summary.paramsText.includes('Crossover'));

    const exitFade = getSignalParamsSummary(config, 'macd_fade', 'exit');
    assert.ok(exitFade.paramsText.includes('Delay 120'));
    assert.ok(exitFade.paramsText.includes('Action:Lock SL'));
  });

  test('getStrategyRulesDiagnostics identifies allowed vs rejected entries, exits, and SL bounds', () => {
    const config = {
      scan_interval: '5m',
      scan_pct_threshold: 1.5,
      scan_lookback: 3,
      entry_side: 'long',
      enabled_signals: ['ema_dual_close', 'macd_impulse'],
      required_signals: ['ema_dual_close'],
      signal_logic: 'combo',
      exit_signals: ['macd_fade'],
      exit_signal_logic: 'any',
      sl_type: 'lookback_low/high',
      sl_lookback_timeframe: '15m',
      sl_lookback_period: 5,
      sl_min_pct: 0.3,
      sl_max_pct: 2.0,
      sl_out_of_bounds_action: 'reject',
      tp_mode: 'exp_rr_seq',
      live_rr_sequence: [1.0, 2.0],
      exit_rr_sequence: [0.0, 1.0],
      risk_pct_per_trade: 1.0,
      max_total_risk_pct: 5.0,
      max_open_trades: 3,
    };

    const focusedOpp = {
      symbol: 'ETHUSDT',
      pct: -2.4,
      dir: 'short',
      sl_dist_pct: 2.8,
      signalResult: {
        allFired: false,
        firedSignals: ['macd_impulse'],
        signals: {
          ema_dual_close: {
            fired: false,
            rejected: true,
            value: 3100,
            threshold: 3120,
            threshold_is_price: true,
            description: 'Rejected by MACD histogram filter',
          },
          macd_impulse: {
            fired: true,
            active: true,
            value: 0.0042,
            threshold: 0,
            description: 'Histogram expanding',
          },
        },
      },
    };

    const diag = getStrategyRulesDiagnostics({
      strategyConfig: config,
      focusedOpp,
      activeTrade: null,
      activeTradeCount: 1,
      totalRiskPct: 1.0,
      startingBal: 10000,
      effectiveGate: 'ACTIVE',
      effectiveReason: 'OK',
      isStrategyPaused: false,
    });

    const sideCheck = diag.entryRules.find(r => r.key === '_entry_side');
    assert.strictEqual(sideCheck.status, 'rejected');

    const emaCheck = diag.entryRules.find(r => r.key === 'ema_dual_close');
    assert.strictEqual(emaCheck.status, 'rejected');
    assert.ok(emaCheck.reasonText.includes('Rejected by MACD histogram filter'));

    const macdCheck = diag.entryRules.find(r => r.key === 'macd_impulse');
    assert.strictEqual(macdCheck.status, 'allowed');

    const slCheck = diag.riskChecks.find(c => c.key === 'sl_bounds');
    assert.strictEqual(slCheck.status, 'rejected');
    assert.ok(slCheck.reasonText.includes('2.80% > Max 2%'));

    const riskCapCheck = diag.riskChecks.find(c => c.key === 'risk_cap');
    assert.ok(!riskCapCheck.configuredText.includes('10x'), 'Deprecated leverage multiplier must not be shown');
  });

  test('fixed five percent stop is not described as clamped to the structural maximum', () => {
    const diag = getStrategyRulesDiagnostics({
      strategyConfig: { sl_type: 'pct', sl_distance_pct: 5, sl_min_pct: 0.3, sl_max_pct: 3, sl_out_of_bounds_action: 'clamp' },
      activeTrade: { symbol: 'RUNEUSDT', entry_price: 100, initial_sl: 105, current_sl: 101 },
    });
    const sl = diag.riskChecks.find(check => check.key === 'sl_bounds');
    assert.strictEqual(sl.liveText, '5.00%');
    assert.strictEqual(sl.status, 'allowed');
    assert.ok(sl.reasonText.includes('structural bounds not applied'));
  });

  test('getStrategyRulesDiagnostics uses initial_sl for active trade SL bounds even after ratcheting', () => {
    const diag = getStrategyRulesDiagnostics({
      strategyConfig: {
        sl_type: 'pct',
        sl_min_pct: 0.5,
        sl_max_pct: 2.0,
        sl_out_of_bounds_action: 'reject',
        leverage: 20,
      },
      focusedOpp: null,
      activeTrade: {
        symbol: 'BTCUSDT',
        entry_price: 100,
        initial_sl: 99,   // 1.00% -> within bounds
        current_sl: 103,  // Ratcheted to lock +3R -> would falsely trip 2% max if used
      },
      activeTradeCount: 1,
      totalRiskPct: 1.0,
      startingBal: 10000,
      effectiveGate: 'ACTIVE',
      effectiveReason: 'OK',
      isStrategyPaused: false,
    });

    const slCheck = diag.riskChecks.find(c => c.key === 'sl_bounds');
    assert.strictEqual(slCheck.status, 'allowed');
    assert.strictEqual(slCheck.liveText, '1.00%');
    assert.ok(slCheck.reasonText.includes('Initial SL 1.00% · fixed percentage stop'));

    const guardsExtras = diag.riskChecks.find(c => c.key === 'guards_extras');
    assert.ok(guardsExtras, 'Must surface guards_extras risk check');
    assert.ok(guardsExtras.configuredText.includes('Fee Drag ≤ 5% of 1R'), `Expected Fee Drag limit in configuredText, got ${guardsExtras.configuredText}`);

    const disabledFeeDiag = getStrategyRulesDiagnostics({
      strategyConfig: {
        sl_type: 'pct',
        max_fee_drag_pct: 0,
      },
      focusedOpp: null,
      activeTrade: null,
      activeTradeCount: 0,
      totalRiskPct: 0,
      startingBal: 1000,
      effectiveGate: 'ACTIVE',
      effectiveReason: 'OK',
      isStrategyPaused: false,
    });
    const disabledGuardsExtras = disabledFeeDiag.riskChecks.find(c => c.key === 'guards_extras');
    assert.ok(disabledGuardsExtras.configuredText.includes('Fee Drag Gate Off'));
  });

  test('formatDiagnosticDetailEntry formats readable keys/values and omits internal metadata', () => {
    assert.strictEqual(formatDiagnosticDetailEntry('ts_ms', 1700000000000), null);
    assert.strictEqual(formatDiagnosticDetailEntry('id', 'abc-123'), null);
    assert.deepStrictEqual(
      formatDiagnosticDetailEntry('sl_dist_pct', 1.256),
      { label: 'SL Distance', value: '1.26%' }
    );
    assert.deepStrictEqual(
      formatDiagnosticDetailEntry('pnl', -42.5),
      { label: 'PnL', value: '-$42.50' }
    );
    assert.deepStrictEqual(
      formatDiagnosticDetailEntry('fees', 20.0418),
      { label: 'Total Fees', value: '$20.04' }
    );
    assert.deepStrictEqual(
      formatDiagnosticDetailEntry('realizedFee', 20.0418),
      { label: 'Commission', value: '$20.04' }
    );
    assert.deepStrictEqual(
      formatDiagnosticDetailEntry('exitRr', -0.65384615),
      { label: 'Exit R:R', value: '-0.65R' }
    );
  });

  test('StrategyDetailView closed trade decision logs combine realized_fee and funding_fee and avoid rejecting closed losses', () => {
    const viewPath = path.join(__dirname, '../views/StrategyDetailView.jsx');
    const src = fs.readFileSync(viewPath, 'utf-8');

    assert.ok(src.includes('Number(trade.realized_fee || trade.commission || 0)'), 'Decision Log closed trade fees must include realized trading commission');
    assert.ok(!src.includes("outcome: isWin ? 'allowed' : 'rejected'"), 'Closed losing trades must not be misclassified as rejected decisions');
    assert.ok(src.includes("verdictLabel: isWin ? 'CLOSED WIN' : 'CLOSED LOSS'"), 'Closed trades must preserve explicit CLOSED WIN / CLOSED LOSS labels');
  });

  test('buildStrategyNarrative summarizes paused, gated, warming, and active states cleanly', () => {
    const paused = buildStrategyNarrative({
      isStrategyPaused: true,
      streamAgeSec: '1.2',
      formatTimeAgo: () => '5s ago',
      formatClockTime: () => '12:00:00',
    });
    assert.strictEqual(paused.tone, 'warning');
    assert.ok(paused.headline.toLowerCase().includes('paused'));

    const gated = buildStrategyNarrative({
      isStrategyPaused: false,
      effectiveGate: 'max_trades',
      effectiveReason: '3/3 positions open',
      gateUpdatedAt: 1700000000000,
      streamAgeSec: '1.0',
      formatTimeAgo: () => '10s ago',
      formatClockTime: () => '12:00:00',
    });
    assert.strictEqual(gated.tone, 'danger');
    assert.ok(gated.headline.includes('MAX_TRADES'));
    assert.ok(gated.when.includes('10s ago'));
  });

  test('buildStrategyNarrative surfaces recentSkipEvent when scanner has no active candidate', () => {
    const skipped = buildStrategyNarrative({
      isStrategyPaused: false,
      effectiveGate: 'ACTIVE',
      bestOpp: { symbol: '---' },
      signalsCount: 2,
      strategyConfig: { watchlist_size: 15, discovery_mode: 'volume', scan_interval: '5m' },
      recentSkipEvent: {
        symbol: 'ENAUSDT',
        shortReason: 'Lookback SL dist 26.08% above max 20%',
        timestamp: 1700000000000,
      },
      streamAgeSec: '1.0',
      formatTimeAgo: () => '12s ago',
      formatClockTime: () => '12:00:00',
    });
    assert.strictEqual(skipped.tone, 'warning');
    assert.ok(skipped.detail.includes('ENAUSDT skipped'));
    assert.ok(skipped.detail.includes('26.08%'));
    assert.ok(skipped.when.includes('12s ago'));
  });

  test('StrategyDetailView implements faceted Decision Log, narrative strip, and clean single-elevation layout', () => {
    const viewPath = path.join(__dirname, '../views/StrategyDetailView.jsx');
    const src = fs.readFileSync(viewPath, 'utf-8');

    assert.ok(src.includes('buildStrategyNarrative'), 'Must render live diagnostic narrative');
    assert.ok(src.includes('getStrategyRulesDiagnostics'), 'Must render entry/exit/risk/SL diagnostic rules');
    assert.ok(src.includes('recentSkipEvent'), 'Must surface recent skipped/removed candidates in narrative');
    assert.ok(src.includes('Candidate Removed:'), 'Must classify removed near-target candidates in Decision Log');
    assert.ok(!src.includes('SignalGauge'), 'Must not render redundant SignalGauge drawer alongside CandidateConditionsGauge');
    assert.ok(src.includes('reasonsOutcome'), 'Must support allowed/rejected/waiting outcome filtering');
    assert.ok(src.includes('reasonsStage'), 'Must support lifecycle stage filtering');
    assert.ok(src.includes('reasonsSymbol'), 'Must support symbol filtering');
    assert.ok(src.includes('hideRoutineMisses'), 'Must support hiding routine scanner misses');
    assert.ok(src.includes("reasonsViewMode === 'story'"), 'Must support By Symbol Story grouping');
    assert.ok(!src.includes('nowMs - 15000'), 'Must not use drifting nowMs fallback timestamps');
  });

  test('StrategyDetailView optimizes very small mobile viewports cleanly', () => {
    const viewPath = path.join(__dirname, '../views/StrategyDetailView.jsx');
    const src = fs.readFileSync(viewPath, 'utf-8');

    assert.ok(src.includes('sticky={false}'), 'Must disable sticky header on StrategyDetailView to preserve mobile viewport space');
    assert.ok(src.includes('hideMetrics'), 'Must hide duplicate global metrics strip in detail ViewHeader');
    assert.ok(src.includes('pb-36'), 'Must clear fixed mobile bottom navigation bar');
    assert.ok(src.includes('grid grid-cols-3'), 'Primary navigation tabs must fit 320px viewports without horizontal scroll');
    assert.ok(src.includes('rulesMobileSection'), 'Must provide mobile section focus filter for Entry/Exit/Risk rules');
    assert.ok(src.includes('visibleReasonsLimit'), 'Must paginate Decision Log items on mobile to avoid double-scroll traps');
    assert.ok(src.includes('sm:max-h-[540px] sm:overflow-y-auto'), 'Decision Log nested scroll must apply only at sm+ breakpoints');
    assert.ok(src.includes('handleCopyLogScope'), 'Must expose bulk log copy handler in Decision Log');
    assert.ok(src.includes("id: 'visible'") && src.includes("id: 'filtered'") && src.includes("id: 'all'"), 'Must expose Visible, Filtered, and All log copy options');
    assert.match(src, /statusMsg:\s*!hasCand\s*\? 'Standby'/,
      'Buffer status must be Standby when no candidate is focused');
    assert.match(src, /\{item\.statusMsg\}/, 'The buffer panel must display its computed status');
  });

  test('formatDecisionLogsForCopy serializes visible, filtered, and all decision logs cleanly', () => {
    const sample = [
      {
        id: '1',
        outcome: 'rejected',
        stage: '2. Entry Signals',
        symbol: 'SOLUSDT',
        direction: 'long',
        title: 'Signal Filter Rejected: EMA Dual #2',
        reason: 'Rejected by MACD (-0.00042)',
        timestamp: 1700000000000,
        details: { message: 'Rejected by MACD (-0.00042)' },
      },
    ];
    const json = formatDecisionLogsForCopy(sample, {
      strategyLabel: '1H hl 3 9 ema dyn',
      scope: 'filtered',
      totalAvailable: 25,
      filters: { outcome: 'rejected', hideRoutineMisses: true },
    });
    const parsed = JSON.parse(json);
    assert.strictEqual(parsed.strategy, '1H hl 3 9 ema dyn');
    assert.strictEqual(parsed.scope, 'filtered');
    assert.strictEqual(parsed.count, 1);
    assert.strictEqual(parsed.totalAvailable, 25);
    assert.strictEqual(parsed.filters.outcome, 'rejected');
    assert.strictEqual(parsed.entries[0].symbol, 'SOLUSDT');
    assert.strictEqual(parsed.entries[0].direction, 'LONG');
    assert.strictEqual(parsed.entries[0].reason, 'Rejected by MACD (-0.00042)');
  });

  test('Slots & Anti-Whipsaw card and narrative reflect live locks, disabled (0c/0m), and slow-TF guidance', () => {
    const hourMs = 60 * 60 * 1000;
    const now = Math.floor(Date.now() / hourMs) * hourMs + 10 * 60 * 1000;

    // 1. Disabled (0c / 0m)
    const disabledDiag = getStrategyRulesDiagnostics({
      strategyConfig: {
        strategy_label: '5m Sniper',
        scan_interval: '5m',
        max_open_trades: 3,
        anti_whipsaw_candle_delay: 0,
        anti_whipsaw_tf_delay_min: 0,
      },
      closedTrades: [{ symbol: 'BTCUSDT', strategy_label: '5m Sniper', status: 'CLOSED', exit_ts: now - 60_000 }],
      nowMs: now,
    });
    const disabledCard = disabledDiag.riskChecks.find(c => c.key === 'concurrency_whipsaw');
    assert.strictEqual(disabledCard.status, 'allowed');
    assert.strictEqual(disabledCard.verdictLabel, 'AW OFF');
    assert.ok(disabledCard.liveText.includes('AW Disabled'), `Expected AW Disabled in liveText: ${disabledCard.liveText}`);
    assert.ok(disabledCard.configuredText.includes('AW Disabled (0c/0m)'), `Expected AW Disabled in configuredText: ${disabledCard.configuredText}`);

    // 2. Focused symbol locked by 3c on 4h (slow-lock guidance included)
    const mtfCfg = {
      strategy_label: '5m MTF Trend Continuation (50R)',
      scan_interval: '5m',
      max_open_trades: 3,
      enabled_signals: ['supertrend', 'supertrend_2', 'ema_dual', 'macd_pbc'],
      signal_timeframes: { supertrend: '4h', supertrend_2: '1h', ema_dual: '15m', macd_pbc: '5m' },
      anti_whipsaw_candle_delay: 3,
      anti_whipsaw_max_tf: '4h',
    };
    const recentClosed = [{ symbol: 'SOLUSDT', strategy_label: '5m MTF Trend Continuation (50R)', status: 'CLOSED', exit_ts: now - 60_000 }];

    const focusedLockDiag = getStrategyRulesDiagnostics({
      strategyConfig: mtfCfg,
      focusedOpp: { symbol: 'SOLUSDT', dir: 'long', pct: 1.5 },
      closedTrades: recentClosed,
      nowMs: now,
    });
    const focusedCard = focusedLockDiag.riskChecks.find(c => c.key === 'concurrency_whipsaw');
    assert.strictEqual(focusedCard.status, 'warning');
    assert.strictEqual(focusedCard.verdictLabel, 'AW LOCKED');
    assert.ok(focusedCard.liveText.includes('Locked'), `Expected Locked in liveText: ${focusedCard.liveText}`);
    assert.ok(focusedCard.reasonText.includes('SOLUSDT locked by Anti-Whipsaw'), `Expected symbol in reasonText: ${focusedCard.reasonText}`);
    assert.ok(focusedCard.configuredText.includes('Max AW TF = 15m'), `Expected fast 5m cap hint in configuredText: ${focusedCard.configuredText}`);

    const lockedNarrative = buildStrategyNarrative({
      bestOpp: { symbol: 'SOLUSDT', dir: 'long', pct: 1.5 },
      strategyConfig: mtfCfg,
      closedTrades: recentClosed,
      nowMs: now,
      formatTimeAgo: () => '1s ago',
      formatClockTime: () => '12:00:00',
    });
    assert.strictEqual(lockedNarrative.tone, 'warning');
    assert.ok(lockedNarrative.headline.includes('Anti-Whipsaw'), `Expected Anti-Whipsaw in narrative: ${lockedNarrative.headline}`);

    // 3. Portfolio-level lock surfaced even when NO CANDIDATE (---) is focused
    const portfolioLockDiag = getStrategyRulesDiagnostics({
      strategyConfig: mtfCfg,
      focusedOpp: { symbol: '---', dir: '---', pct: 0 },
      closedTrades: recentClosed,
      nowMs: now,
    });
    const portfolioCard = portfolioLockDiag.riskChecks.find(c => c.key === 'concurrency_whipsaw');
    assert.strictEqual(portfolioCard.status, 'warning');
    assert.strictEqual(portfolioCard.verdictLabel, '1 AW LOCK');
    assert.ok(portfolioCard.liveText.includes('1 AW Locked'), `Expected 1 AW Locked in liveText: ${portfolioCard.liveText}`);
    assert.ok(portfolioCard.reasonText.includes('SOL'), `Expected SOL in portfolio reasonText: ${portfolioCard.reasonText}`);
  });

  test('isStage3BlockActive clears expired blocks even when oppLastUpdate is missing (prevents stuck Stage 3 Block · Watching badge)', () => {
    const now = Date.UTC(2026, 11, 2, 6, 27, 54);
    const eightHoursAgo = now - 8 * 60 * 60 * 1000;

    // 1. Stale untimed block from 8 hours ago with missing oppLastUpdate must NOT stay active
    assert.strictEqual(
      isStage3BlockActive({ logTs: eightHoursAgo, expiresAt: eightHoursAgo + 90_000, hasExplicitDuration: false }, now, undefined),
      false,
    );
    assert.strictEqual(
      isStage3BlockActive({ logTs: eightHoursAgo, expiresAt: eightHoursAgo + 90_000, hasExplicitDuration: false }, now, 0),
      false,
    );

    // 2. Expired explicit cooldown must NOT stay active even if oppLastUpdate is close
    assert.strictEqual(
      isStage3BlockActive({ logTs: now - 10_000, expiresAt: now - 1_000, hasExplicitDuration: true }, now, now - 5_000),
      false,
    );

    // 3. Active cooldown before expiresAt remains active
    assert.strictEqual(
      isStage3BlockActive({ logTs: now - 10_000, expiresAt: now + 30_000, hasExplicitDuration: true }, now, undefined),
      true,
    );

    // 4. Fresh untimed block within 90s remains active
    assert.strictEqual(
      isStage3BlockActive({ logTs: now - 20_000, expiresAt: now + 70_000, hasExplicitDuration: false }, now, now),
      true,
    );
  });

  test('buildStrategyNarrative surfaces when a monitored symbol is held by another strategy in the session', () => {
    const narrative = buildStrategyNarrative({
      bestOpp: { symbol: 'DJTUSDT', dir: 'long', pct: 0.12 },
      firedCount: 1,
      signalsCount: 3,
      strategyConfig: { scan_interval: '1h', scan_pct_threshold: 0, symbols: ['DJTUSDT'] },
      isStaticWatchlist: true,
      staticSymbols: ['DJTUSDT'],
      otherStrategyTrade: { symbol: 'DJTUSDT', direction: 'SHORT', strategy_label: 'DJT Short Strategy' },
      lastScanTs: Date.now() - 1000,
      formatTimeAgo: () => '1s ago',
      formatClockTime: () => '06:27:54',
    });
    assert.strictEqual(narrative.tone, 'warning');
    assert.ok(narrative.headline.includes('DJTUSDT held by DJT Short Strategy (SHORT)'), narrative.headline);
    assert.ok(narrative.detail.includes('Live signals continue evaluating (1/3 fired)'), narrative.detail);
  });

  test('buildStrategyNarrative surfaces activeStage3Block instead of claiming entry is passing through Stage 3 when signals fired', () => {
    const now = Date.now();
    const narrative = buildStrategyNarrative({
      bestOpp: { symbol: 'ZEREBROUSDT', dir: 'long', pct: 0.81 },
      entryMet: true,
      firedCount: 1,
      signalsCount: 1,
      strategyConfig: { scan_interval: '1h', sl_type: 'pct', sl_distance_pct: 2.7 },
      activeStage3Block: {
        logTs: now - 5_000,
        expiresAt: now + 45_000,
        hasExplicitDuration: true,
        reason: 'Gain5 1h L 0.67R (Gain5 1h L 0.67R): Entry skipped - Trade spacing active (45s remaining)',
      },
      lastScanTs: now - 1_000,
      formatTimeAgo: () => '5s ago',
      formatClockTime: () => '12:00:00',
    });
    assert.strictEqual(narrative.tone, 'warning');
    assert.ok(narrative.headline.includes('ZEREBROUSDT signals ready — held at Stage 3'), narrative.headline);
    assert.ok(narrative.detail.includes('Trade spacing active (45s remaining)'), narrative.detail);
    assert.ok(narrative.when.includes('5s ago'), narrative.when);
  });
});



