import React from 'react';
import { createRoot } from 'react-dom/client';
import { BacktestPanel } from '../../src/components/BacktestPanel.jsx';
import { ConfigModal } from '../../src/components/ConfigModal.jsx';
import { TooltipProvider } from '../../src/components/ui/tooltip.jsx';
import { initializeAuth } from '../../src/api/client.js';
import { useTradingStore } from '../../src/store/trading.js';
import { HistoryView } from '../../src/views/HistoryView.jsx';
import TradesView from '../../src/views/TradesView.jsx';
import StrategyDetailView from '../../src/views/StrategyDetailView.jsx';
import { DecisionLog } from '../../src/components/DecisionLog.jsx';
import { ViewHeader, BrandedSelect } from '../../src/components/ui/primitives.jsx';
import { StrategyCard } from '../../src/views/DashboardView.jsx';
import { useVisibility, usePageWakeup } from '../../src/hooks/useVisibility.js';
import '../../src/index.css';

const store = useTradingStore.getState();
const config = {
  ...store.config,
  strategy_label: 'Browser Fixture',
  symbols: ['BTCUSDT'],
  scan_interval: '5m',
  global_scanner_enabled: false,
};
const noop = async () => {};
const opened = new Date(Date.now() - 3600000).toISOString();
const closed = new Date(Date.now() - 1800000).toISOString();
const trade = {
  id: 'browser-trade', sessionId: 'browser-session', symbol: 'BTCUSDT', direction: 'LONG',
  strategy_label: config.strategy_label, status: 'CLOSED_TP', trading_mode: 'paper',
  entry_ts: opened, exit_ts: closed, entry_price: 100, exit_price: 110, pnl: 10, qty: 1,
};
useTradingStore.setState({
  config, availableSymbols: ['BTCUSDT'], fetchAvailableSymbols: noop,
  fetchTradeHistory: noop, fetchLifetimeAnalytics: noop, fetchSessions: noop,
  initialStatusLoaded: true, historyLoading: false, sessionsLoading: false, analyticsLoading: false,
  strategyId: 'browser-session',
  tradeHistory: [trade, { ...trade, id: 'browser-trade-2', symbol: 'ETHUSDT' }],
  sessionList: [{ id: 'browser-session', startTime: opened, endTime: closed, status: 'closed', paperMode: true, totalPnl: 10, config }],
});
initializeAuth();
const params = new URLSearchParams(location.search);
if (params.get('screen') === 'history' && location.hash.includes('backtest')) {
  useTradingStore.setState({ viewMode: 'full', config: {
    ...config, strategy_label: '4H MACD EMA9-21 Max2 Pullbacks (Paper) - Demo', scan_interval: '4h',
  } });
}
const longName = 'Supertrend 1D 5pct SL 3R TP 1.5R Trail (1.0%) (Imported) Test Name Ending Alpha';
const longVariantName = 'Supertrend 1D 5pct SL 5R TP 2R Trail (0.5%) (Imported) Variant Ending Beta';
const longBaseConfig = {...config, strategy_label: longName, strategy_variants: [
  {...config, strategy_label: 'Other variant'}, {...config, strategy_label: longVariantName}
]};
const longVariantConfig = {...config, strategy_label: longVariantName};
if (params.get('screen')?.startsWith('long-name')) {
  useTradingStore.setState({ config: longBaseConfig, viewMode: 'full', fetchLogs: noop });
}

// Use the real store and page-lifecycle hooks with a disconnected mock socket.
function ResumeFixture() {
  const hidden = useVisibility();
  const setThrottled = useTradingStore(state => state.setThrottled);
  React.useEffect(() => setThrottled(hidden), [hidden, setThrottled]);
  const wake = React.useCallback(reason => setThrottled(false, { forceResync: true, reason }), [setThrottled]);
  usePageWakeup(wake);
  return <ViewHeader title="Resume" sticky={false} hideAlertBar />;
}

if (params.get('screen') === 'resume') {
  const sent = [];
  window.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    send(raw) { sent.push(JSON.parse(raw)); }
    close() {}
  };
  useTradingStore.setState({
    sessionActive: true, strategyId: 'resume-session', isThrottled: false,
    isSyncingOnResume: false, initialStatusLoaded: true, viewMode: 'full',
    ws: null, balance: 1234, totalPnl: 34, realizedPnl: 34, activePnl: 0,
    activeTrades: [], fetchLogs: noop, fetchAnalytics: noop,
  });
  useTradingStore.getState().connectWS();
  const ws = useTradingStore.getState().ws;
  const sendStatus = (fields) => ws.onmessage({ data: JSON.stringify({
    type: 'status', running: true, strategyId: 'resume-session',
    activeTrades: [], activePnl: 0, ...fields,
  }) });
  ws.onopen();
  sendStatus({ _resumeSeq: sent.findLast(m => m.resync)?.resumeSeq,
    _serverTs: Date.now(), balance: 1234, totalPnl: 34, realizedPnl: 34 });
  window.resumeFixture = { sent, sendStatus, state: () => useTradingStore.getState(),
    hide() {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    },
    wake() {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('resume'));
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    },
  };
}
if (params.get('screen') === 'strategy-diag') {
  useTradingStore.setState({
    config: {
      ...config,
      strategy_variants: [
        { strategy_label: 'Diagnostic Variant', scan_interval: '4h', symbols: ['ETHUSDT'],
          enabled_signals: ['macd_impulse'], signal_params: { macd_impulse_max_pullbacks: 2 } },
        { strategy_label: 'Unrelated Variant', scan_interval: '1d' },
      ],
    },
    viewMode: 'balanced', fetchLogs: noop,
    lastScanTs: Date.now(), lastAuthoritativeUpdateTs: Date.now(),
    scannerResults: [{ symbol: 'BTCUSDT', pct: 1, dir: 'LONG' }],
    variantScannerResults: {
      'Diagnostic Variant': [{ symbol: 'ETHUSDT', pct: 4, dir: 'LONG',
        signalResult: { allFired: false, firedSignals: [], signals: { macd_impulse: {
          fired: false, rejected: true, description: 'Pullback limit exceeded',
          value: 3, threshold: 2, macd_filter: { pullback_count: 3, max_pullbacks: 2 },
        } } } }],
    },
    activeTrades: [],
    tradeHistory: [{ ...trade, strategy_label: 'Diagnostic Variant', symbol: 'ETHUSDT' }, trade],
    logs: [
      { id: 'diagnostic-log', msg: '[Decision] ETHUSDT (Diagnostic Variant) Entry skipped - Pullback limit exceeded', ts_ms: Date.now() },
      { id: 'unrelated-log', msg: '[Decision] BTCUSDT (Unrelated Variant) Entry skipped - unrelated-only-log', ts_ms: Date.now() },
    ],
  });
}

const liveIdentityBase = {
  ...config, strategy_label: '3 9 ema 1d', trading_mode: 'live', paper_mode: false,
  scan_interval: '1d', strategy_variants: [
    {...config, strategy_label: 'First variant', trading_mode: 'live', paper_mode: false},
    {...config, strategy_label: 'Second variant', trading_mode: 'live', paper_mode: false},
    {...config, strategy_label: '4H MACD EMA9-21 Max2 Pullbacks (Paper)', scan_interval: '4h', trading_mode: 'paper', paper_mode: true},
  ],
};
if (params.get('screen') === 'variant-identity') {
  useTradingStore.setState({
    config: liveIdentityBase, sessionActive: true, sessionPaused: params.get('paused') === '1',
    pausedStrategies: ['4H MACD EMA9-21 Max2 Pullbacks (Paper)'],
    activeTrades: params.get('positions') === 'zero' ? [] : [{...trade, strategy_label: liveIdentityBase.strategy_label, status: 'OPEN'},
      {...trade, id: 'second-open', strategy_label: liveIdentityBase.strategy_label, status: 'OPEN'}],
    wsStatus: 'live', isSyncingOnResume: false, isThrottled: false,
    viewMode: 'full',
  });
  window.savedVariantIdentity = null;
}
const screens = {
  resume: <ResumeFixture />,
  'variant-identity': <div className="relative h-[100dvh] w-full overflow-hidden"><ConfigModal
    initialConfig={{...liveIdentityBase.strategy_variants[2], strategy_variants: liveIdentityBase.strategy_variants}}
    baseConfig={params.get('root') ? {...liveIdentityBase, strategy_label: params.get('root')} : liveIdentityBase} initialEditingVariantIndex={2} isEdit
    onSave={async value => { window.savedVariantIdentity = value; return true; }} onClose={noop} /></div>,
  'long-name-preset': <div className="relative h-[100dvh] w-full overflow-hidden"><ConfigModal initialConfig={longVariantConfig} initialEditingVariantIndex={1} baseConfig={longBaseConfig} isEdit onSave={noop} onClose={noop} /></div>,
  'long-name-strategy': <StrategyDetailView s={{strategy_label: longName}} onBack={noop} />,
  'long-name-dashboard': <div className="px-2 flex flex-col gap-2"><StrategyCard s={{strategy_label: longName, sessionActive: true, totalPnl: 10, activePnl: 1, activeTradeCount: 1}} config={longBaseConfig} viewMode="list" onClick={noop} onEdit={noop} onPause={noop} /><StrategyCard s={{strategy_label: longVariantName, sessionActive: true, totalPnl: 10, activePnl: 1, activeTradeCount: 1}} config={longBaseConfig} viewMode="compact" onClick={noop} onEdit={noop} onPause={noop} /></div>,
  'long-name-select': <div className="p-2"><BrandedSelect aria-label="Strategy selector" wrapLabelOnMobile value={longName} options={[{value:longName,label:longName},{value:'other',label:longVariantName}]} onChange={noop} /></div>,
  backtest: <BacktestPanel />,
  history: <HistoryView />,
  trades: <TradesView />,
  strategy: <StrategyDetailView s={{ strategy_label: config.strategy_label }} onBack={noop} />,
  'strategy-diag': <StrategyDetailView s={{ strategy_label: 'Diagnostic Variant' }} onBack={noop} />,
  log: <DecisionLog />,
};
const screen = params.has('backtest') ? screens.backtest : screens[params.get('screen')];
createRoot(document.getElementById('root')).render(
  <TooltipProvider>
    {screen || (
      <div className="relative h-[100dvh] w-full overflow-hidden">
        <ConfigModal initialConfig={config} onSave={noop} onClose={noop} />
      </div>
    )}
  </TooltipProvider>,
);
