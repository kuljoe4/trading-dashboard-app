import test from 'node:test';
import assert from 'node:assert/strict';
import { rankBacktestWatchlist, buildStaticWatchlistPatch, scopeSnapshot, hasInheritedScope, staticWatchlistChanges } from '../utils/backtestWatchlist.js';

const trade = (symbol, pnl, i, exit_reason = 'STOP_LOSS') => ({symbol, pnl, exit_reason, exit_ts: 1700000000000 + i * 1000});
test('strict screen uses complete closed trades, excluding end-of-test forced liquidation', () => {
  const strong = Array.from({length: 12}, (_, i) => trade('ETHUSDT', i % 3 === 0 ? -3 : 10, i));
  const weak = [trade('BTCUSDT', -10, 0), trade('BTCUSDT', 900, 1, 'BACKTEST_END_FORCE_CLOSE')];
  const rows = rankBacktestWatchlist({
    trades: [...strong, ...weak],
    symbolPerformance: [
      {symbol:'ETHUSDT', totalTrades:12, totalPnl:68, isRecommended:true},
      {symbol:'BTCUSDT', totalTrades:2, totalPnl:890, isRecommended:true},
      {symbol:'XRPUSDT', totalTrades:20, totalPnl:100, isRecommended:true},
    ],
  });
  const eth = rows.find(r => r.symbol === 'ETHUSDT');
  assert.equal(eth.robust,true);
  assert.equal(eth.closedTrades,12);
  assert.equal(eth.exTop3,38);
  assert.equal(eth.lossStreak,1);
  const btc = rows.find(r => r.symbol === 'BTCUSDT');
  assert.equal(btc.recommended,false);
  assert.equal(btc.closedPnl,-10);
  assert.equal(rows.find(r => r.symbol === 'XRPUSDT').robust,false);
});
test('one giant winner and long losing streak do not pass stricter screen', () => {
  const trades = Array.from({length:12}, (_,i)=>trade('BTCUSDT',i===11?1000:-10,i));
  const [row] = rankBacktestWatchlist({trades,symbolPerformance:[{symbol:'BTCUSDT',totalTrades:12,totalPnl:890,isRecommended:true}]});
  assert.equal(row.lossStreak,11);
  assert.equal(row.robust,false);
  assert.equal(row.exTop3,-110);
});
test('static replacement is exact, disables rotation and solo entries without deleting overrides', () => {
  const config = {strategy_label:'Base', symbols:['BTCUSDT','BNBUSDT'], global_scanner_enabled:true,
    single_symbol_configs:[{symbol:'BTCUSDT',enabled:true,custom_config:{risk_pct_per_trade:.2}}],
    watchlist_auto_rotate:true, risk_pct_per_trade:.5, exit_signals:['supertrend']};
  const patch = buildStaticWatchlistPatch(config,['ethusdt','ETHUSDT',' SOLUSDT ']);
  assert.deepEqual(patch.symbols,['ETHUSDT','SOLUSDT']);
  assert.equal(patch.global_scanner_enabled,false);
  assert.equal(patch.watchlist_auto_rotate,false);
  assert.equal(patch.watchlist_locked,true);
  assert.equal(patch.single_symbol_configs[0].enabled,false);
  assert.deepEqual(patch.single_symbol_configs[0].custom_config,{risk_pct_per_trade:.2});
  assert.equal(config.single_symbol_configs[0].enabled,true);
  assert.equal('risk_pct_per_trade' in patch,false);
  assert.equal('strategy_label' in patch,false);
  assert.deepEqual(staticWatchlistChanges(config,patch).removed,['BTCUSDT','BNBUSDT']);
  assert.notEqual(scopeSnapshot(config),scopeSnapshot({...config,...patch}));
});
test('empty, excluded and over-limit lists cannot be applied; inherited variant scope detected', () => {
  assert.throws(()=>buildStaticWatchlistPatch({},[]),/at least one/);
  assert.throws(()=>buildStaticWatchlistPatch({excluded_symbols:['ETHUSDT']},['ETHUSDT']),/Excluded/);
  assert.throws(()=>buildStaticWatchlistPatch({},['ETHUSDT'],['ETHUSDT']),/Excluded/);
  assert.throws(()=>buildStaticWatchlistPatch({watchlist_max_symbols:1},['BTCUSDT','ETHUSDT']),/limit/);
  assert.equal(hasInheritedScope({strategy_variants:[{strategy_label:'Inherited'}]}),true);
  assert.equal(hasInheritedScope({strategy_variants:[buildStaticWatchlistPatch({},['BTCUSDT'])]}),false);
});
