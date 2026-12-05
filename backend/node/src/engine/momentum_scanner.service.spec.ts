import { MomentumScannerService } from './momentum_scanner.service'

describe('MomentumScannerService', () => {
  let service: MomentumScannerService
  let klineStore: any
  let tickerCache: any

  beforeEach(() => {
    klineStore = {
      getRecentCandles: jest.fn(),
      getRawCandles: jest.fn(),
    }

    tickerCache = {
      getTicker: jest.fn(),
      topByVolume: jest.fn().mockReturnValue([{ symbol: 'BTCUSDT' }]),
    }

    const marketFeed = {
        getSymbolFilters: jest.fn().mockReturnValue({ filters: [] }),
        resolveInterval: jest.fn().mockImplementation((val) => val || "1m")
    }

    service = new MomentumScannerService(klineStore, tickerCache, marketFeed as any)
  })

  it('skips scanning symbols with invalid candle prices', () => {
    const invalidCandles = Array.from({ length: 20 }, (_, idx) => ({
      time: idx,
      open: 1,
      high: 1,
      low: 1,
      close: idx === 19 ? 0 : 1,
      volume: 1,
    }))

    klineStore.getRawCandles.mockReturnValueOnce(invalidCandles)

    const result = (service as any).scanSymbol('BTCUSDT', '1m', { scan_lookback: 1 })

    expect(result).toBeNull()
  })

  it('excludes active position symbols passed via excludedSymbols', () => {
    const validCandles = Array.from({ length: 20 }, (_, idx) => ({
      time: idx,
      open: 50,
      high: 60,
      low: 40,
      close: idx === 19 ? 60 : 50,
      volume: 1,
    }))
    klineStore.getRawCandles.mockReturnValue(validCandles)
    tickerCache.getTicker.mockReturnValue({ price: 60, volume_24h: 1000 })
    tickerCache.topByVolume.mockReturnValue([{ symbol: 'BTCUSDT' }, { symbol: 'ETHUSDT' }])

    const config: any = { global_scanner_enabled: true, watchlist_size: 5 }
    const results = service.scan(config, ['BTCUSDT'])

    expect(results.some(opp => opp.symbol === 'BTCUSDT')).toBe(false)
    expect(results.some(opp => opp.symbol === 'ETHUSDT')).toBe(true)
  })

  it('calculates momentum from valid candles', () => {
    const validCandles = Array.from({ length: 20 }, (_, idx) => ({
      time: idx,
      open: idx === 19 ? 50 : 49,
      high: idx === 19 ? 60 : 50,
      low: idx === 19 ? 40 : 48,
      close: idx === 19 ? 60 : 50,
      volume: 1,
    }))

    klineStore.getRawCandles.mockReturnValueOnce(validCandles)
    tickerCache.getTicker.mockReturnValue({ price: 60, volume_24h: 1000 })

    klineStore.getRawCandles.mockReturnValue(validCandles)
    const result = (service as any).scanSymbol('BTCUSDT', '1m', { scan_lookback: 1 })

    expect(result).not.toBeNull()
    expect(result.opp.symbol).toBe('BTCUSDT')
    expect(result.opp.momentum).toBeCloseTo(20)
    expect(result.opp.price).toBe(60)
    expect(result.opp.volume_24h).toBe(1000)
  })

  it('keeps solo #1 gainer (watchlist_size=1, change_pct, long) active with pinned LONG direction during a counter-trend pullback candle', () => {
    // 2 candles where price pulls back slightly from 100 to 99.8 (-0.2%)
    const pullbackCandles = [
      { time: 1, open: 100, high: 101, low: 99, close: 100, volume: 10 },
      { time: 2, open: 100, high: 100.2, low: 99.5, close: 99.8, volume: 10 },
    ]
    klineStore.getRawCandles.mockReturnValue(pullbackCandles)
    tickerCache.getTicker.mockReturnValue({ price: 99.8, volume_24h: 5000000 })

    const config: any = {
      watchlist_size: 1,
      discovery_mode: 'change_pct',
      entry_side: 'long',
      scan_lookback: 1,
      scan_pct_threshold: 0.3,
      scan_min_volume_usdt: 500000,
    }

    const result = (service as any).scanSymbol('SOLUSDT', '5m', config, false)
    expect(result).not.toBeNull()
    expect(result.opp.symbol).toBe('SOLUSDT')
    expect(result.opp.direction).toBe('LONG')
    expect(result.opp.momentum).toBeCloseTo(-0.2)
  })

  it('keeps solo #1 loser (watchlist_size=1, loss_pct, short) active with pinned SHORT direction during a bounce candle and cold-start warmup', () => {
    const bounceCandles = [
      { time: 1, open: 50, high: 50.5, low: 49.5, close: 50, volume: 10 },
      { time: 2, open: 50, high: 50.2, low: 49.9, close: 50.05, volume: 10 },
    ]
    klineStore.getRawCandles.mockReturnValue(bounceCandles)
    tickerCache.getTicker.mockReturnValue({ price: 50.05, volume_24h: 2000000 })

    const config: any = {
      watchlist_size: 1,
      discovery_mode: 'loss_pct',
      entry_side: 'short',
      scan_lookback: 1,
      scan_pct_threshold: 0,
      scan_min_volume_usdt: 500000,
    }

    const result = (service as any).scanSymbol('XRPUSDT', '5m', config, false)
    expect(result).not.toBeNull()
    expect(result.opp.symbol).toBe('XRPUSDT')
    expect(result.opp.direction).toBe('SHORT')

    // Cold-start warmup (< lookback + 1 candles) should still return the leader opportunity
    klineStore.getRawCandles.mockReturnValue([{ time: 1, open: 50, high: 50, low: 50, close: 50, volume: 10 }])
    const warmingResult = (service as any).scanSymbol('XRPUSDT', '5m', config, false)
    expect(warmingResult).not.toBeNull()
    expect(warmingResult.opp.symbol).toBe('XRPUSDT')
    expect(warmingResult.opp.direction).toBe('SHORT')
    expect(warmingResult.opp.candle_count).toBe(1)
  })

  it('still filters out sub-threshold and wrong-direction symbols for larger dynamic watchlists (watchlist_size > 1)', () => {
    const pullbackCandles = [
      { time: 1, open: 100, high: 101, low: 99, close: 100, volume: 10 },
      { time: 2, open: 100, high: 100.2, low: 99.5, close: 99.8, volume: 10 },
    ]
    klineStore.getRawCandles.mockReturnValue(pullbackCandles)
    tickerCache.getTicker.mockReturnValue({ price: 99.8, volume_24h: 5000000 })

    const config: any = {
      watchlist_size: 50,
      discovery_mode: 'volume',
      entry_side: 'long',
      scan_lookback: 1,
      scan_pct_threshold: 0.3,
      scan_min_volume_usdt: 500000,
    }

    const result = (service as any).scanSymbol('SOLUSDT', '5m', config, false)
    expect(result).toBeNull()
  })

  it('scans explicit static symbols (e.g. DJTUSDT) even when global_scanner_enabled is false and pins LONG direction during a red candle', () => {
    const redHourlyCandles = [
      { time: 1, open: 4.82, high: 4.86, low: 4.78, close: 4.81, volume: 1000 },
      { time: 2, open: 4.81, high: 4.83, low: 4.76, close: 4.795, volume: 1200 },
    ]
    klineStore.getRawCandles.mockReturnValue(redHourlyCandles)
    tickerCache.getTicker.mockReturnValue({ price: 4.795, volume_24h: 6280000 })

    const config: any = {
      strategy_label: 'DJT 5 9 ema MACD 5m',
      global_scanner_enabled: false,
      symbols: ['DJTUSDT'],
      scan_interval: '1h',
      scan_lookback: 1,
      scan_pct_threshold: 0,
      entry_side: 'long',
    }

    const results = service.scan(config)
    expect(results).toHaveLength(1)
    expect(results[0].symbol).toBe('DJTUSDT')
    expect(results[0].direction).toBe('LONG')
    expect(results[0].price).toBeCloseTo(4.795)
    expect(results[0].momentum).toBeLessThan(0)
  })

  it('returns empty results when global_scanner_enabled is false and symbols is empty', () => {
    const config: any = {
      global_scanner_enabled: false,
      symbols: [],
      watchlist_size: 10,
    }
    const results = service.scan(config)
    expect(results).toEqual([])
  })

  it('supports 2-character USDT base assets (e.g. OPUSDT) and triggers refreshExchangeInfoIfMissing for explicit symbols lacking filters', () => {
    const candles = [
      { time: 1, open: 1.0, high: 1.05, low: 0.99, close: 1.0, volume: 100 },
      { time: 2, open: 1.0, high: 1.06, low: 1.0, close: 1.04, volume: 100 },
    ]
    klineStore.getRawCandles.mockReturnValue(candles)
    tickerCache.getTicker.mockReturnValue({ price: 1.04, volume_24h: 1000000 })

    const refreshSpy = jest.fn()
    const customFeed = {
      getSymbolFilters: jest.fn((sym: string) => (sym === 'OPUSDT' ? { filters: [] } : undefined)),
      resolveInterval: jest.fn((val: string) => val || '1h'),
      refreshExchangeInfoIfMissing: refreshSpy,
    }
    const customScanner = new MomentumScannerService(klineStore, tickerCache, customFeed as any)

    const opResults = customScanner.scan({
      global_scanner_enabled: false,
      symbols: ['OPUSDT'],
      scan_interval: '1h',
      scan_lookback: 1,
      scan_pct_threshold: 0,
    } as any)
    expect(opResults).toHaveLength(1)
    expect(opResults[0].symbol).toBe('OPUSDT')

    const missingResults = customScanner.scan({
      global_scanner_enabled: false,
      symbols: ['NEWTRADFIUSDT'],
      scan_interval: '1h',
      scan_lookback: 1,
      scan_pct_threshold: 0,
    } as any)
    expect(missingResults).toEqual([])
    expect(refreshSpy).toHaveBeenCalledWith('NEWTRADFIUSDT')
  })

  it('keeps explicit static symbols scanned when held by another strategy in excludedSymbols, while honoring config.excluded_symbols', () => {
    const candles = [
      { time: 1, open: 4.66, high: 4.68, low: 4.64, close: 4.659, volume: 200 },
      { time: 2, open: 4.659, high: 4.67, low: 4.65, close: 4.662, volume: 180 },
    ]
    klineStore.getRawCandles.mockReturnValue(candles)
    tickerCache.getTicker.mockReturnValue({ price: 4.662, volume_24h: 6280000 })

    const staticCfg: any = {
      strategy_label: 'DJT 5 9 ema MACD 5m',
      global_scanner_enabled: false,
      symbols: ['DJTUSDT'],
      scan_interval: '1h',
      scan_lookback: 1,
      scan_pct_threshold: 0,
      entry_side: 'long',
    }

    // Another strategy holds DJTUSDT SHORT, so TradingSessionService passes ['DJTUSDT'] as excludedSymbols
    const results = service.scan(staticCfg, ['DJTUSDT'])
    expect(results).toHaveLength(1)
    expect(results[0].symbol).toBe('DJTUSDT')
    expect(results[0].direction).toBe('LONG')

    // User-configured config.excluded_symbols must still exclude the symbol
    const userExcludedResults = service.scan({ ...staticCfg, excluded_symbols: ['DJTUSDT'] }, ['DJTUSDT'])
    expect(userExcludedResults).toEqual([])
  })

  it('emits configured tp_ratio as prospect_rr for fixed TP (never dividing by sl_distance_pct) and omits it for Dynamic R:R modes', () => {
    const candles = Array.from({ length: 20 }, (_, idx) => ({
      time: idx,
      open: 100,
      high: 102,
      low: 99,
      close: idx === 19 ? 101.5 : 100,
      volume: 1000,
    }))
    klineStore.getRawCandles.mockReturnValue(candles)
    tickerCache.getTicker.mockReturnValue({ price: 101.5, volume_24h: 5000000 })

    const fixedRes = (service as any).scanSymbol('ZEREBROUSDT', '1h', {
      scan_lookback: 1,
      scan_pct_threshold: 0,
      entry_side: 'long',
      sl_type: 'pct',
      sl_distance_pct: 2.7,
      tp_mode: 'fixed',
      tp_ratio: 0.67,
    })
    expect(fixedRes).not.toBeNull()
    expect(fixedRes.opp.prospect_rr).toBe(0.67)

    const ratchetRes = (service as any).scanSymbol('ZEREBROUSDT', '1h', {
      scan_lookback: 1,
      scan_pct_threshold: 0,
      entry_side: 'long',
      sl_type: 'pct',
      sl_distance_pct: 2.7,
      tp_mode: 'exp_rr_seq',
      tp_ratio: 0.67,
      live_rr_sequence: [1.2, 2, 3, 5],
      exit_rr_sequence: [0, 1, 2, 3],
    })
    expect(ratchetRes).not.toBeNull()
    expect(ratchetRes.opp.prospect_rr).toBeUndefined()
  })
})




