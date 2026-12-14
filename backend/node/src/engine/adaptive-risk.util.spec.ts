import { extractTradeSignalUnit } from './adaptive-risk.util';

describe('extractTradeSignalUnit', () => {
  it('falls back to recorded risk when initial risk is null', () => {
    expect(extractTradeSignalUnit({
      pnl: -20,
      initial_risk_usdt: null,
      risk_usdt: 10,
      rr: -1.5,
    })).toBe(-2);
  });

  it('falls back to R-multiple when neither risk amount is available', () => {
    expect(extractTradeSignalUnit({
      pnl: -20,
      initial_risk_usdt: null,
      rr: -1.5,
    })).toBe(-1.5);
  });

  it('falls back to raw signed PnL when neither risk nor R-multiple is available', () => {
    expect(extractTradeSignalUnit({ pnl: -20, initial_risk_usdt: null })).toBe(-20);
  });
});
