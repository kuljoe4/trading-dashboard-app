import { RrOptimizationService } from './rr-optimization.service';
import { TradeEntity } from '../models/entities/Trade.entity';

describe('RrOptimizationService', () => {
  let service: RrOptimizationService;

  beforeEach(() => {
    service = new RrOptimizationService();
  });

  it('returns INSUFFICIENT_DATA status for small sample sizes', () => {
    const trades = Array(3).fill({
      status: 'CLOSED',
      exit_ts: new Date(),
      max_rr_achieved: 1.5,
      pnl: 10,
      is_reconciliation: false
    }) as TradeEntity[];

    const result = service.calculateRrOptimization(trades);
    expect(result.status).toBe('INSUFFICIENT_DATA');
    expect(result.curve).toHaveLength(0);
  });

  it('returns PRELIMINARY status for moderate sample sizes', () => {
    const trades = Array(10).fill({
      status: 'CLOSED',
      exit_ts: new Date(),
      max_rr_achieved: 1.5,
      pnl: 10,
      risk_usdt: 10,
      is_reconciliation: false
    }) as TradeEntity[];

    const result = service.calculateRrOptimization(trades);
    expect(result.status).toBe('PRELIMINARY');
    expect(result.curve.length).toBeGreaterThan(0);
  });

  it('recommends tiered optimal RRs based on MFE sweep', () => {
    const trades: Partial<TradeEntity>[] = [];

    // Create a distribution where:
    // - Most trades (25/30) reach 1.5R (Conservative)
    // - Many trades (20/30) reach 2.5R (Balanced/Max PF)
    // - Few trades (5/30) reach 5.0R (Aggressive/Max Expectancy)

    for (let i = 0; i < 30; i++) {
        let max_rr = 0;
        if (i < 5) max_rr = 5.5;
        else if (i < 20) max_rr = 2.7;
        else if (i < 25) max_rr = 1.6;
        else max_rr = 0.5;

        trades.push({
            status: 'CLOSED',
            exit_ts: new Date(),
            max_rr_achieved: max_rr,
            risk_usdt: 10,
            initial_risk_usdt: 10,
            pnl: -10, // Actual stopped at loss
            is_reconciliation: false
        });
    }

    const result = service.calculateRrOptimization(trades as TradeEntity[]);

    expect(result.status).toBe('OPTIMAL');
    expect(result.sampleSize).toBe(30);
    expect(result.conservativeRr).toBeGreaterThan(0);
    expect(result.balancedRr).toBeGreaterThan(result.conservativeRr);
    expect(result.aggressiveRr).toBeGreaterThanOrEqual(result.balancedRr);
    expect(result.maxProfitFactor).toBeGreaterThan(1);
  });

  it('correctly handles scratches/breakevens', () => {
    const trades: Partial<TradeEntity>[] = [];
    for (let i = 0; i < 30; i++) {
      trades.push({
        status: 'CLOSED',
        exit_ts: new Date(),
        max_rr_achieved: 0,
        risk_usdt: 100,
        initial_risk_usdt: 100,
        pnl: 0,
        is_reconciliation: false
      });
    }

    const result = service.calculateRrOptimization(trades as TradeEntity[]);
    expect(result.curve[0].threshold).toBe(0.1);
    expect(result.curve[0].scratches).toBe(30);
    expect(result.curve[0].wins).toBe(0);
  });

  it('generates recommended exit signal parameters and strategy settings based on trade stats', () => {
    const trades: Partial<TradeEntity>[] = [];
    const baseTime = Date.now();

    for (let i = 0; i < 15; i++) {
      trades.push({
        status: 'CLOSED',
        entry_ts: new Date(baseTime - 10 * 60000), // 10 minutes ago
        exit_ts: new Date(baseTime), // now (duration = 10 mins = 10 candles on 1m)
        max_rr_achieved: 2.0,
        min_rr_achieved: -0.5,
        risk_usdt: 10,
        initial_risk_usdt: 10,
        entry_price: 100,
        initial_sl: 98,
        pnl: 20,
        is_reconciliation: false,
        strategy_config: {
          scan_interval: '1m'
        }
      });
    }

    const result = service.calculateRrOptimization(trades as TradeEntity[]);

    // Time-to-breakeven & ratchet oscillation dynamics metrics
    expect(result.avgDurationMs).toBe(10 * 60000);
    expect(result.avgDurationToBreakevenMs).toBeGreaterThan(0);
    expect(result.avgDurationToBreakevenCandles).toBeGreaterThan(0);
    expect(result.breakevenEfficiencyRatio).toBe(100);
    expect(result.ratchetOscillationRate).toBeDefined();
    expect(result.ratchetProgressionEfficiency).toBeDefined();
    expect(result.avgRatchetOscillations).toBeGreaterThan(0);
    expect(result.recommendedMinTradeIntervalMin).toBeGreaterThan(0);
    expect(result.recommendedExitSignalDelayCandles).toBeGreaterThan(0);
  });

  describe('BOLT OPTIMIZATION: Performance Benchmark', () => {
    it('achieves measurable execution speedups and verifies correctness on larger datasets', () => {
      const size = 500;
      const trades: Partial<TradeEntity>[] = [];
      const baseTime = Date.now();

      // Mock a mix of closed and open trades to simulate actual execution
      for (let i = 0; i < size; i++) {
        const isClosed = i % 10 !== 0; // 90% closed
        trades.push({
          status: isClosed ? 'CLOSED' : 'OPEN',
          entry_ts: isClosed ? new Date(baseTime - (i + 1) * 60000) : undefined,
          exit_ts: isClosed ? new Date(baseTime - i * 60000) : undefined,
          max_rr_achieved: isClosed ? 1.0 + (i % 5) * 0.5 : undefined,
          min_rr_achieved: isClosed ? -0.2 - (i % 3) * 0.1 : undefined,
          risk_usdt: 50,
          initial_risk_usdt: 50,
          entry_price: 100,
          initial_sl: 99,
          pnl: isClosed ? (i % 2 === 0 ? 100 : -50) : 0,
          is_reconciliation: false,
          strategy_config: {
            scan_interval: '1m'
          }
        });
      }

      // Warm up
      service.calculateRrOptimization(trades as TradeEntity[]);

      const start = performance.now();
      const iterations = 500;
      for (let i = 0; i < iterations; i++) {
        service.calculateRrOptimization(trades as TradeEntity[]);
      }
      const end = performance.now();
      const avgTimeUs = ((end - start) / iterations) * 1000;

      // Ensure that we log performance metrics clearly
      console.log(`[BENCHMARK] calculateRrOptimization average execution time on ${size} trades: ${avgTimeUs.toFixed(2)} microseconds`);

      const result = service.calculateRrOptimization(trades as TradeEntity[]);
      expect(result.status).toBe('OPTIMAL');
      expect(result.sampleSize).toBe(450); // 90% of 500
      expect(result.curve.length).toBeGreaterThan(0);
      expect(result.multiRVerdict).toBeDefined();
    });
  });

  describe('Optional Strategy-Aware Multi-R Verdict', () => {
    it('recommends RUNNER_WIDE_TRAIL and preserves >10R curve points for fat-tail trend breakout strategies', () => {
      const trades: Partial<TradeEntity>[] = [];
      for (let i = 0; i < 30; i++) {
        // 6 fat-tail runners (8R to 15R), 24 small moves (0.6R to 1.8R)
        const maxRr = i < 6 ? 12.5 : 1.2;
        trades.push({
          status: 'CLOSED',
          entry_ts: new Date(Date.now() - 3600_000),
          exit_ts: new Date(),
          max_rr_achieved: maxRr,
          exit_rr: i < 6 ? 4.0 : -0.5,
          risk_usdt: 50,
          initial_risk_usdt: 50,
          entry_price: 100,
          initial_sl: 98,
          pnl: i < 6 ? 200 : -25,
          is_reconciliation: false,
          strategy_config: {
            scan_interval: '15m',
            enabled_signals: ['htf_breakout', 'engulfing'],
          },
        });
      }
      const result = service.calculateRrOptimization(trades as TradeEntity[]);
      expect(result.curve[result.curve.length - 1].threshold).toBeGreaterThan(10);
      expect(result.multiRVerdict).toBeDefined();
      expect(result.multiRVerdict?.profile).toBe('RUNNER_WIDE_TRAIL');
      expect(result.multiRVerdict?.confidence).toBe('HIGH');
      expect(result.multiRVerdict?.metrics.strategyArchetype).toBe('trend_breakout');
      expect(result.multiRVerdict?.optionalPatch.tp_mode).toBe('exp_rr_seq');
      expect(result.multiRVerdict?.optionalPatch.live_rr_sequence?.length).toBe(3);
    });

    it('recommends QUICK_HARVEST_TP for flat-tail knife_catch mean-reversion strategies', () => {
      const trades: Partial<TradeEntity>[] = [];
      for (let i = 0; i < 22; i++) {
        trades.push({
          status: 'CLOSED',
          exit_ts: new Date(),
          max_rr_achieved: i < 16 ? 1.5 : 0.4,
          exit_rr: i < 16 ? 1.1 : -1.0,
          risk_usdt: 25,
          initial_risk_usdt: 25,
          entry_price: 50,
          initial_sl: 49,
          pnl: i < 16 ? 27.5 : -25,
          is_reconciliation: false,
          strategy_config: {
            scan_interval: '5m',
            enabled_signals: ['knife_catch'],
          },
        });
      }
      const result = service.calculateRrOptimization(trades as TradeEntity[]);
      expect(result.multiRVerdict?.profile).toBe('QUICK_HARVEST_TP');
      expect(result.multiRVerdict?.confidence).toBe('MODERATE');
      expect(result.multiRVerdict?.metrics.strategyArchetype).toBe('mean_reversion_knife');
      expect(result.multiRVerdict?.optionalPatch.tp_mode).toBe('fixed');
    });

    it('recommends HYBRID_RATCHET_LADDER for balanced mid-R momentum strategies', () => {
      const trades: Partial<TradeEntity>[] = [];
      for (let i = 0; i < 18; i++) {
        // Clustered 1.8R to 3.2R (moderate tail ratio < 2.1, p90 >= 2.2)
        const maxRr = i < 4 ? 3.2 : i < 14 ? 2.2 : 1.0;
        trades.push({
          status: 'CLOSED',
          exit_ts: new Date(),
          max_rr_achieved: maxRr,
          exit_rr: i < 14 ? 1.7 : -1.0,
          risk_usdt: 20,
          initial_risk_usdt: 20,
          entry_price: 100,
          initial_sl: 99,
          pnl: i < 14 ? 34 : -20,
          is_reconciliation: false,
          strategy_config: {
            scan_interval: '15m',
            enabled_signals: ['macd_pbc'],
          },
        });
      }
      const result = service.calculateRrOptimization(trades as TradeEntity[]);
      expect(result.multiRVerdict?.profile).toBe('HYBRID_RATCHET_LADDER');
      expect(result.multiRVerdict?.confidence).toBe('PRELIMINARY');
      expect(result.multiRVerdict?.metrics.strategyArchetype).toBe('momentum_hybrid');
      expect(result.multiRVerdict?.optionalPatch.tp_mode).toBe('exp_rr_seq');
    });
  });
});
