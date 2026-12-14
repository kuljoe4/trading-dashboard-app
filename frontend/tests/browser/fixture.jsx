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
const screens = {
  backtest: <BacktestPanel />,
  history: <HistoryView />,
  trades: <TradesView />,
  strategy: <StrategyDetailView s={{ strategy_label: config.strategy_label }} onBack={noop} />,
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
