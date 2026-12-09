import { rankCandidatesWithLookbackAndPullbacks } from './candidate-ranking';

describe('candidate-ranking (lookback SL caps + post-EMA pullback cross verification)', () => {
  const baseConfig: any = {
    sl_type: 'lookback_low/high',
    sl_min_pct: 0.3,
    sl_max_pct: 2.5,
    sl_out_of_bounds_action: 'clamp',
    enabled_signals: ['ema_dual', 'macd_impulse'],
  };

  const makeCandidate = (
    symbol: string,
    opts: {
      score?: number;
      allFired?: boolean;
      rawSl?: number;
      slDist?: number;
      slClamped?: boolean;
      slRejected?: boolean;
      maxPullbacks?: number;
      pullbackCount?: number;
      exactCrossFound?: boolean;
      awaitingEma?: boolean;
      searchingCross?: boolean;
      breakoutRank?: any;
      price?: number;
      supertrendSl?: number;
    } = {},
  ) => {
    const maxPullbacks = opts.maxPullbacks ?? 2;
    const pullbackCount = opts.pullbackCount ?? 0;
    const gateValue = opts.awaitingEma
      ? 'Awaiting EMA Dual'
      : opts.searchingCross
        ? 'Locating cross…'
        : `#${pullbackCount}${opts.exactCrossFound === false ? '+' : ''} / ${maxPullbacks}`;

    return {
      symbol,
      price: opts.price ?? 100,
      score: opts.score ?? 80,
      raw_sl_dist_pct: opts.rawSl ?? 1.2,
      sl_dist_pct: opts.slDist ?? opts.rawSl ?? 1.2,
      sl_max_pct: 2.5,
      sl_clamped: opts.slClamped ?? false,
      sl_rejected: opts.slRejected ?? false,
      breakout_rank: opts.breakoutRank,
      signalResult: {
        allFired: Boolean(opts.allFired),
        details: {
          ...(opts.supertrendSl
            ? { supertrend: { fired: true, slPrice: opts.supertrendSl } }
            : {}),
          ...(maxPullbacks > 0
            ? {
                macd_impulse: {
                  fired: Boolean(opts.allFired),
                  macd_filter: {
                    max_pullbacks: maxPullbacks,
                    pullback_count: pullbackCount,
                    exact_cross_found: opts.exactCrossFound ?? true,
                    searching_cross: opts.searchingCross ?? false,
                    gates: [{ key: 'pullback_limit', value: gateValue }],
                  },
                },
              }
            : {}),
        },
      },
    };
  };

  it('deranks unlocated-cross candidates below verified and awaiting_ema candidates, while keeping all valid SL candidates ahead of clamped/rejected SL', () => {
    const candidates = [
      makeCandidate('REJECTED_TROUGH', { score: 99, pullbackCount: 4, maxPullbacks: 2, rawSl: 0.8 }),
      makeCandidate('CLAMPED_SL', { score: 96, rawSl: 4.5, slDist: 2.5, slClamped: true, exactCrossFound: true }),
      makeCandidate('UNLOCATED_CROSS', { score: 95, rawSl: 1.0, exactCrossFound: false, pullbackCount: 0 }),
      makeCandidate('AWAITING_EMA', { score: 85, rawSl: 1.0, awaitingEma: true }),
      makeCandidate('VERIFIED_WIDE_SL', { score: 90, rawSl: 2.1, exactCrossFound: true, pullbackCount: 1 }),
      makeCandidate('VERIFIED_TIGHT_SL', { score: 75, rawSl: 0.8, exactCrossFound: true, pullbackCount: 0 }),
      makeCandidate('FIRED_READY', { score: 70, allFired: true, rawSl: 1.4, exactCrossFound: true, pullbackCount: 0 }),
    ];

    const ranked = rankCandidatesWithLookbackAndPullbacks(candidates, baseConfig);
    expect(ranked.map((c) => c.symbol)).toEqual([
      'FIRED_READY',
      'VERIFIED_TIGHT_SL',
      'VERIFIED_WIDE_SL',
      'AWAITING_EMA',
      'UNLOCATED_CROSS',
      'CLAMPED_SL',
      'REJECTED_TROUGH',
    ]);

    expect(ranked[0].candidate_rank.tier).toBe(6);
    expect(ranked[1].candidate_rank.sl_cap_room_pct).toBeCloseTo(1.7);
    expect(ranked[4].candidate_rank.pullback_status).toBe('unlocated_cross');
    expect(ranked[5].candidate_rank.sl_status).toBe('clamped');
    expect(ranked[6].candidate_rank.tier).toBe(0);
  });

  it('ranks lookback SL candidates toward sl_max_pct headroom even when pullback caps are disabled', () => {
    const candidates = [
      makeCandidate('OVER_CAP_CLAMPED', { maxPullbacks: 0, score: 98, rawSl: 3.8, slDist: 2.5, slClamped: true }),
      makeCandidate('NEAR_CAP_SL', { maxPullbacks: 0, score: 92, rawSl: 2.3 }),
      makeCandidate('BEST_ROOM_SL', { maxPullbacks: 0, score: 78, rawSl: 0.7 }),
    ];

    const ranked = rankCandidatesWithLookbackAndPullbacks(candidates, baseConfig);
    expect(ranked.map((c) => c.symbol)).toEqual([
      'BEST_ROOM_SL',
      'NEAR_CAP_SL',
      'OVER_CAP_CLAMPED',
    ]);
    expect(ranked[0].candidate_rank.sl_cap_used_pct).toBeCloseTo(28.0);
    expect(ranked[1].candidate_rank.sl_cap_room_pct).toBeCloseTo(0.2);
    expect(ranked[2].candidate_rank.sl_status).toBe('clamped');
  });

  it('refines dynamic SL distance from Supertrend slPrice and keeps breakout past_cap at bottom', () => {
    const stConfig: any = {
      sl_type: 'supertrend',
      sl_min_pct: 0.3,
      sl_max_pct: 2.0,
      sl_out_of_bounds_action: 'clamp',
      enabled_signals: ['supertrend', 'htf_breakout'],
    };

    const candidates = [
      makeCandidate('PAST_BREAKOUT', {
        maxPullbacks: 0,
        score: 99,
        allFired: true,
        price: 100,
        supertrendSl: 99.0,
        breakoutRank: { status: 'past_cap', distance_to_target_pct: 5, expansion_pct: 5, cap_pct: 2, cap_room_pct: 0 },
      }),
      makeCandidate('ST_OVER_CAP', {
        maxPullbacks: 0,
        score: 95,
        price: 100,
        supertrendSl: 96.5, // 3.5% > 2.0% cap
      }),
      makeCandidate('ST_FIT_CAP', {
        maxPullbacks: 0,
        score: 80,
        price: 100,
        supertrendSl: 99.1, // 0.9% <= 2.0% cap
      }),
    ];

    const ranked = rankCandidatesWithLookbackAndPullbacks(candidates, stConfig);
    expect(ranked.map((c) => c.symbol)).toEqual([
      'ST_FIT_CAP',
      'ST_OVER_CAP',
      'PAST_BREAKOUT',
    ]);
    expect(ranked[0].candidate_rank.sl_status).toBe('within_cap');
    expect(ranked[1].candidate_rank.sl_status).toBe('clamped');
    expect(ranked[2].candidate_rank.tier).toBe(0);
  });

  it('bubbles truly nearest actionable MACD Impulse candidates above expanding and late/rejected ones', () => {
    const macdConfig: any = {
      sl_type: 'lookback_low/high',
      sl_min_pct: 0.3,
      sl_max_pct: 2.5,
      sl_out_of_bounds_action: 'clamp',
      enabled_signals: ['macd_impulse'],
      signal_logic: 'all',
    };

    const candidates = [
      {
        symbol: 'LATE_BAR7',
        direction: 'long',
        price: 100,
        score: 99,
        raw_sl_dist_pct: 0.6,
        sl_dist_pct: 0.6,
        sl_max_pct: 2.5,
        signalResult: {
          allFired: false,
          details: {
            macd_impulse: {
              fired: false,
              rejected: true,
              status: 'blocked',
              value: 7,
              threshold: 2,
              macd_filter: {
                mode: 'macd_impulse',
                histogram: 0.004,
                prev_histogram: 0.003,
                bar_count: 7,
                max_entry_candle: 2,
                expected_sign: 'positive',
                rejected: true,
              },
            },
          },
        },
      },
      {
        symbol: 'EXPANDING_FAR',
        direction: 'long',
        price: 100,
        score: 92,
        raw_sl_dist_pct: 0.7,
        sl_dist_pct: 0.7,
        sl_max_pct: 2.5,
        signalResult: {
          allFired: false,
          details: {
            macd_impulse: {
              fired: false,
              rejected: false,
              status: 'approaching',
              value: 0,
              threshold: 1,
              macd_filter: {
                mode: 'macd_impulse',
                histogram: -0.008,
                prev_histogram: -0.005,
                recent_hist: [-0.002, -0.003, -0.005, -0.008],
                expected_sign: 'positive',
              },
            },
          },
        },
      },
      {
        symbol: 'NEAR_ZERO_FLIP',
        direction: 'long',
        price: 100,
        score: 75,
        raw_sl_dist_pct: 1.5,
        sl_dist_pct: 1.5,
        sl_max_pct: 2.5,
        signalResult: {
          allFired: false,
          details: {
            macd_impulse: {
              fired: false,
              rejected: false,
              status: 'approaching',
              value: 0,
              threshold: 1,
              macd_filter: {
                mode: 'macd_impulse',
                histogram: -0.0005,
                prev_histogram: -0.0025,
                recent_hist: [-0.008, -0.005, -0.0025, -0.0005],
                expected_sign: 'positive',
              },
            },
          },
        },
      },
    ];

    const ranked = rankCandidatesWithLookbackAndPullbacks(candidates, macdConfig);
    expect(ranked.map((c) => c.symbol)).toEqual([
      'NEAR_ZERO_FLIP',
      'EXPANDING_FAR',
      'LATE_BAR7',
    ]);
    expect(ranked[0].candidate_rank.entry_signal_state).toBe('approaching');
    expect(ranked[0].candidate_rank.entry_readiness_pct).toBeGreaterThanOrEqual(85);
    expect(ranked[1].candidate_rank.entry_readiness_pct).toBeLessThan(40);
    expect(ranked[2].candidate_rank.entry_signal_state).toBe('blocked_or_late');
    expect(ranked[2].candidate_rank.tier).toBe(2);
  });
});

