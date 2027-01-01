import {
  adverseFill, fundingCashflow, isLiveReplayCooldownBlocked, resolveLiveReplayEntrySides,
} from './backtest-parity.util';
import { SessionConfig } from '../models/SessionConfig';

describe('cost-aware replay rules', () => {
  const hour = 3600000;
  const day = 24 * hour;
  const tf = (t: string) => t === '1d' ? day : hour;
  const cfg = Object.assign(new SessionConfig(), { scan_interval: '1d', entry_side: 'both', anti_whipsaw_candle_delay: 1,
    anti_whipsaw_tf_delay_min: 0, min_trade_interval_min: 0 });
  it('uses the static scanner momentum side even at zero threshold, but honors pinned one-sided targets', () => {
    expect(resolveLiveReplayEntrySides({...cfg, scan_pct_threshold: 0}, true, -1)).toEqual(['SHORT']);
    expect(resolveLiveReplayEntrySides({...cfg, scan_pct_threshold: 0}, true, 0)).toEqual(['LONG']);
    expect(resolveLiveReplayEntrySides({...cfg, entry_side: 'long'}, true, -1)).toEqual(['LONG']);
    expect(resolveLiveReplayEntrySides({...cfg, entry_side: 'long'}, false, -1)).toEqual([]);
    expect(resolveLiveReplayEntrySides(cfg, true, null)).toEqual([]);
  });
  it('unblocks at the next UTC candle, not a full 24h after a late-day exit', () => {
    const start = Date.UTC(2026,0,1);
    const history = [{entry_ts: start+hour, exit_ts: start+23*hour, exit_reason: 'STOP_LOSS', pnl: -1}];
    expect(isLiveReplayCooldownBlocked(history, cfg, start+23.5*hour, false, tf)).toBe(true);
    expect(isLiveReplayCooldownBlocked(history, cfg, start+day, false, tf)).toBe(false);
    expect(isLiveReplayCooldownBlocked(history, {...cfg, min_trade_interval_min: 90}, start+day, false, tf)).toBe(true);
  });
  it('allows knife bypass only when both trades are knives and still observes earlier gated trades', () => {
    const start = Date.UTC(2026,0,1);
    const history = [{entry_ts:start+hour, exit_ts:start+2*hour, exit_reason:'STOP_LOSS', pnl:-1, is_knife:true}];
    const config = {...cfg, anti_whipsaw_allow_knife:true};
    expect(isLiveReplayCooldownBlocked(history, config, start+3*hour, true, tf)).toBe(false);
    expect(isLiveReplayCooldownBlocked(history, config, start+3*hour, false, tf)).toBe(true);
    expect(isLiveReplayCooldownBlocked([{...history[0],is_knife:false}, ...history], config, start+3*hour, true, tf)).toBe(true);
  });
  it('uses signed funding cashflows and adverse fills for both sides', () => {
    const event = {time: 100, markPrice: 100, rate: .001};
    expect(fundingCashflow('LONG', 10,event)).toBe(-1);
    expect(fundingCashflow('SHORT', 10,event)).toBe(1);
    expect(fundingCashflow('SHORT', 10,{...event,rate:-.001})).toBe(-1);
    expect(adverseFill(100,'LONG',true,.1)).toBeCloseTo(100.1);
    expect(adverseFill(100,'LONG',false,.1)).toBeCloseTo(99.9);
    expect(adverseFill(100,'SHORT',true,.1)).toBeCloseTo(99.9);
    expect(adverseFill(100,'SHORT',false,.1)).toBeCloseTo(100.1);
  });
});
