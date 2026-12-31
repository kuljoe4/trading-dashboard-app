import { BNF_CRYPTO_UNIVERSE, fetchLiveBnfCryptoScan } from './bnf-live-scanner.util';

describe('BNF live scanner module', () => {
  it('resolves its runtime helpers in Jest and scans buffered candles without REST', async () => {
    const candles = Array.from({ length: 60 }, () => ({
      open: 100,
      high: 102,
      low: 98,
      close: 100,
      volume: 1000,
      isClosed: true,
    }));
    const fetchImpl = jest.fn(async () => { throw new Error('Unexpected REST request'); });

    const result = await fetchLiveBnfCryptoScan({ maPeriod: 25, timeframe: '1d' }, {
      getBufferedCandles: () => candles,
      fetchImpl,
      delayMs: 0,
      nowMs: 1700000000000,
    });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.summary.ramHits).toBe(BNF_CRYPTO_UNIVERSE.length);
    expect(result.candidates).toHaveLength(BNF_CRYPTO_UNIVERSE.length);
    expect(result.candidates[0]).toMatchObject({ sma: 100, deviationPct: 0 });
    expect(result.candidates[0].exitAssessment).toBeDefined();
    expect(result.sectorGroups.length).toBeGreaterThan(0);
  });
});
