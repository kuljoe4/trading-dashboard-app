import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import api, {
  sanitizeSessionConfig, createSessionAPI, normalizeUrl, formatApiErrorMessage,
  initializeAuth, presetsAPI, sessionAPI,
} from './client.js'

describe('normalizeUrl', () => {
  it('passes through null/undefined', () => {
    assert.strictEqual(normalizeUrl(null), null)
    assert.strictEqual(normalizeUrl(undefined), undefined)
  })

  it('removes trailing slashes', () => {
    assert.equal(normalizeUrl('https://api.example.com/'), 'https://api.example.com')
    assert.equal(normalizeUrl('https://api.example.com///'), 'https://api.example.com')
  })

  it('fixes double protocols', () => {
    assert.equal(normalizeUrl('https://https://api.example.com'), 'https://api.example.com')
    assert.equal(normalizeUrl('http://http://api.example.com'), 'http://api.example.com')
    assert.equal(normalizeUrl('https://https//api.example.com'), 'https://api.example.com')
  })

  it('fixes missing colons', () => {
    assert.equal(normalizeUrl('https//api.example.com'), 'https://api.example.com')
    assert.equal(normalizeUrl('http//api.example.com'), 'http://api.example.com')
  })

  it('handles user provided case from logs', () => {
    assert.equal(normalizeUrl('https://https//backend-staging2-7ec5.up.railway.app'), 'https://backend-staging2-7ec5.up.railway.app')
  })

  it('enforces protocol if requested', () => {
    assert.equal(normalizeUrl('http://api.example.com', 'https'), 'https://api.example.com')
    assert.equal(normalizeUrl('https://https//api.example.com', 'wss'), 'wss://api.example.com')
  })
})

describe('sanitizeSessionConfig', () => {
  it('keeps only allowed session config keys', () => {
    const config = {
      scan_interval: '1m',
      entry_side: 'long',
      unsupported_field: 'remove-me',
      signal_params: { ma_period: 10 },
    }

    const sanitized = sanitizeSessionConfig(config)

    assert.equal(sanitized.scan_interval, '1m')
    assert.equal(sanitized.entry_side, 'long')
    assert.strictEqual(sanitized.unsupported_field, undefined)
    assert.deepEqual(sanitized.signal_params, { ma_period: 10 })
  })

  it('returns an empty object for invalid config values', () => {
    assert.deepEqual(sanitizeSessionConfig(null), {})
    assert.deepEqual(sanitizeSessionConfig([]), {})
    assert.deepEqual(sanitizeSessionConfig('not-an-object'), {})
  })

  it('preserves numeric and boolean config values', () => {
    const config = {
      max_open_trades: 3,
      paper_mode: false,
      trading_mode: 'testnet',
    }

    const sanitized = sanitizeSessionConfig(config)

    assert.equal(sanitized.max_open_trades, 3)
    assert.equal(sanitized.paper_mode, false)
    assert.equal(sanitized.trading_mode, 'testnet')
  })

  it('passes sanitized payload to axios on start', async () => {
    const postCalls = []
    const mockApi = {
      post: (url, body) => {
        postCalls.push({ url, body })
        return Promise.resolve({ data: { strategyId: 'abc123' } })
      },
      get: () => Promise.resolve({}),
      patch: () => Promise.resolve({}),
      delete: () => Promise.resolve({}),
    }

    const customSessionAPI = createSessionAPI(mockApi)
    const config = {
      scan_interval: '1m',
      unsupported_field: 'remove-me',
    }

    const result = await customSessionAPI.start(config, true)

    assert.equal(postCalls.length, 1)
    assert.equal(postCalls[0].url, '/session/start')
    assert.deepEqual(postCalls[0].body, {
      config: { scan_interval: '1m' },
      paper_mode: true,
      sessionId: undefined,
    })
    assert.equal(result.data.strategyId, 'abc123')
  })

  it('passes sanitized payload to axios on update', async () => {
    const patchCalls = []
    const mockApi = {
      post: () => Promise.resolve({}),
      get: () => Promise.resolve({}),
      patch: (url, body) => {
        patchCalls.push({ url, body })
        return Promise.resolve({ data: { success: true } })
      },
      delete: () => Promise.resolve({}),
    }

    const customSessionAPI = createSessionAPI(mockApi)
    const config = {
      max_open_trades: 2,
      illegal_key: 'drop-this',
    }

    const result = await customSessionAPI.update('session-123', config)

    assert.equal(patchCalls.length, 1)
    assert.equal(patchCalls[0].url, '/session/session-123')
    assert.deepEqual(patchCalls[0].body, {
      config: { max_open_trades: 2 },
    })
    assert.equal(result.data.success, true)
  })

  it('sanitizes a browser-like session start payload before sending', async () => {
    const postCalls = []
    const mockApi = {
      post: (url, body) => {
        postCalls.push({ url, body })
        return Promise.resolve({ data: { strategyId: 'browser-style' } })
      },
      get: () => Promise.resolve({}),
      patch: () => Promise.resolve({}),
      delete: () => Promise.resolve({}),
    }

    const customSessionAPI = createSessionAPI(mockApi)
    const config = {
      scan_interval: '5m',
      scan_lookback: 3,
      enabled_signals: ['momentum_pct'],
      signal_logic: 'any',
      signal_params: { ma_period: 10, ema_period: 20 },
      paper_mode: true,
      trading_mode: 'paper',
      unsupported_field: 'should-be-removed',
      extra_debug: true,
    }

    const result = await customSessionAPI.start(config, true)

    assert.equal(postCalls.length, 1)
    assert.equal(postCalls[0].url, '/session/start')
    assert.deepEqual(postCalls[0].body, {
      config: {
        scan_interval: '5m',
        scan_lookback: 3,
        enabled_signals: ['momentum_pct'],
        signal_logic: 'any',
        signal_params: { ma_period: 10, ema_period: 20 },
        paper_mode: true,
        trading_mode: 'paper',
      },
      paper_mode: true,
      sessionId: undefined,
    })
    assert.equal(result.data.strategyId, 'browser-style')
  })

  it('recursively sanitizes strategy_variants and single_symbol_configs', () => {
    const config = {
      strategy_label: 'Main',
      strategy_variants: [
        {
          strategy_label: 'Variant 1',
          unknown_variant_prop: 'oops',
          signal_params: { ma_period: 20 }
        }
      ],
      single_symbol_configs: [
        {
          symbol: 'BTCUSDT',
          enabled: true,
          unknown_symbol_prop: 'oops',
          custom_config: {
            strategy_label: 'Custom BTC',
            unknown_custom_prop: 'oops'
          }
        }
      ]
    }
    const sanitized = sanitizeSessionConfig(config)

    assert.equal(sanitized.strategy_variants.length, 1)
    assert.equal(sanitized.strategy_variants[0].strategy_label, 'Variant 1')
    assert.strictEqual(sanitized.strategy_variants[0].unknown_variant_prop, undefined)
    assert.deepEqual(sanitized.strategy_variants[0].signal_params, { ma_period: 20 })

    assert.equal(sanitized.single_symbol_configs.length, 1)
    assert.equal(sanitized.single_symbol_configs[0].symbol, 'BTCUSDT')
    assert.strictEqual(sanitized.single_symbol_configs[0].unknown_symbol_prop, undefined)
    assert.equal(sanitized.single_symbol_configs[0].custom_config.strategy_label, 'Custom BTC')
    assert.strictEqual(sanitized.single_symbol_configs[0].custom_config.unknown_custom_prop, undefined)
  })

  it('converts stringified signal_params back to object', () => {
    const config = {
      signal_params: JSON.stringify({ ma_period: 50 })
    }
    const sanitized = sanitizeSessionConfig(config)
    assert.deepEqual(sanitized.signal_params, { ma_period: 50 })
  })

  it('preserves auto_scale_min_notional', () => {
    const config = {
      auto_scale_min_notional: false
    }
    const sanitized = sanitizeSessionConfig(config)
    assert.strictEqual(sanitized.auto_scale_min_notional, false)
  })

  it('removes signal_params if it is null', () => {
    const config = {
      signal_params: null
    }
    const sanitized = sanitizeSessionConfig(config)
    assert.strictEqual(sanitized.signal_params, undefined)
  })

  it('preserves smart watchlist and trailing stop fields', () => {
    const config = {
      smart_watchlist_enabled: true,
      smart_watchlist_sensitivity: 0.8,
      trailing_stop_enabled: true,
      trailing_stop_distance_pct: 1.5,
      signal_timeframes: { ema: '5m' }
    }
    const sanitized = sanitizeSessionConfig(config)
    assert.strictEqual(sanitized.smart_watchlist_enabled, true)
    assert.strictEqual(sanitized.smart_watchlist_sensitivity, 0.8)
    assert.strictEqual(sanitized.trailing_stop_enabled, true)
    assert.strictEqual(sanitized.trailing_stop_distance_pct, 1.5)
    assert.deepEqual(sanitized.signal_timeframes, { ema: '5m' })
  })

  it('preserves combo signal logic and required signal lists', () => {
    const config = {
      signal_logic: 'combo',
      required_signals: ['macd_pbc'],
      exit_signal_logic: 'combo',
      required_exit_signals: ['macd_fade']
    }
    const sanitized = sanitizeSessionConfig(config)
    assert.strictEqual(sanitized.signal_logic, 'combo')
    assert.deepEqual(sanitized.required_signals, ['macd_pbc'])
    assert.strictEqual(sanitized.exit_signal_logic, 'combo')
    assert.deepEqual(sanitized.required_exit_signals, ['macd_fade'])
  })

  it('preserves MACD Histogram Filter fields inside signal_params for persistence', () => {
    const config = {
      enabled_signals: ['ema_dual_cross'],
      signal_params: {
        entry_ema_fast: 9,
        entry_ema_slow: 21,
        ema_dual_macd_filter: true,
        macd_fast: 12,
        macd_slow: 26,
        macd_signal: 9
      }
    }
    const sanitized = sanitizeSessionConfig(config)
    assert.deepEqual(sanitized.enabled_signals, ['ema_dual_cross'])
    assert.deepEqual(sanitized.signal_params, {
      entry_ema_fast: 9,
      entry_ema_slow: 21,
      ema_dual_macd_filter: true,
      macd_fast: 12,
      macd_slow: 26,
      macd_signal: 9
    })
  })

  it('preserves HTF EMA Cross ranking fields and SL exceeds max rejection flag for persistence', () => {
    const config = {
      reject_entry_if_sl_exceeds_max: true,
      htf_ema_cross_boost_enabled: true,
      htf_ema_cross_interval: '4h',
      htf_ema_cross_count: 5,
      htf_ema_fast_period: 12,
      htf_ema_slow_period: 26,
      htf_ema_cross_max_boost: 30.0,
      htf_ema_cross_rr_weight: 2.0,
      htf_ema_cross_prefer_fresh: false,
      htf_ema_cross_max_bars: 8,
      htf_ema_cross_catalog_enabled: true,
      watchlist_rotate_mode: 'htf_ema_cross',
      watchlist_htf_freshness_filter: 'fresh_or_near',
      watchlist_htf_direction_filter: 'LONG',
      watchlist_htf_min_score: 70,
      force_risk_release: false,
      release_risk_on_est_pnl_be: true,
      release_risk_est_pnl_mode: 'rr',
      release_risk_est_pnl_min_usdt: -2.5,
      release_risk_est_pnl_min_rr: 0.5,
      macd_impulse_max_entry_candle: 1,
      signal_params: {
        macd_impulse_max_entry_candle: 1,
      },
      strategy_variants: [{
        strategy_label: 'MACD Variant',
        watchlist_rotate_mode: 'score',
        watchlist_htf_freshness_filter: 'fresh_only',
        watchlist_htf_direction_filter: 'SHORT',
        watchlist_htf_min_score: 80,
        macd_impulse_max_entry_candle: 2,
        signal_params: {
          macd_impulse_max_entry_candle: 2,
        },
      }],
    }
    const sanitized = sanitizeSessionConfig(config)
    assert.strictEqual(sanitized.reject_entry_if_sl_exceeds_max, true)
    assert.strictEqual(sanitized.htf_ema_cross_boost_enabled, true)
    assert.strictEqual(sanitized.htf_ema_cross_interval, '4h')
    assert.strictEqual(sanitized.htf_ema_cross_count, 5)
    assert.strictEqual(sanitized.htf_ema_fast_period, 12)
    assert.strictEqual(sanitized.htf_ema_slow_period, 26)
    assert.strictEqual(sanitized.htf_ema_cross_max_boost, 30.0)
    assert.strictEqual(sanitized.htf_ema_cross_rr_weight, 2.0)
    assert.strictEqual(sanitized.htf_ema_cross_prefer_fresh, false)
    assert.strictEqual(sanitized.htf_ema_cross_max_bars, 8)
    assert.strictEqual(sanitized.htf_ema_cross_catalog_enabled, true)
    assert.strictEqual(sanitized.watchlist_rotate_mode, 'htf_ema_cross')
    assert.strictEqual(sanitized.watchlist_htf_freshness_filter, 'fresh_or_near')
    assert.strictEqual(sanitized.watchlist_htf_direction_filter, 'LONG')
    assert.strictEqual(sanitized.watchlist_htf_min_score, 70)
    assert.strictEqual(sanitized.force_risk_release, false)
    assert.strictEqual(sanitized.release_risk_on_est_pnl_be, true)
    assert.strictEqual(sanitized.release_risk_est_pnl_mode, 'rr')
    assert.strictEqual(sanitized.release_risk_est_pnl_min_usdt, -2.5)
    assert.strictEqual(sanitized.release_risk_est_pnl_min_rr, 0.5)
    assert.strictEqual(sanitized.macd_impulse_max_entry_candle, undefined)
    assert.strictEqual(sanitized.signal_params.macd_impulse_max_entry_candle, 1)
    assert.strictEqual(sanitized.strategy_variants[0].watchlist_rotate_mode, 'score')
    assert.strictEqual(sanitized.strategy_variants[0].watchlist_htf_freshness_filter, 'fresh_only')
    assert.strictEqual(sanitized.strategy_variants[0].watchlist_htf_direction_filter, 'SHORT')
    assert.strictEqual(sanitized.strategy_variants[0].watchlist_htf_min_score, 80)
    assert.strictEqual(sanitized.strategy_variants[0].macd_impulse_max_entry_candle, undefined)
    assert.strictEqual(sanitized.strategy_variants[0].signal_params.macd_impulse_max_entry_candle, 2)
  })

  it('preserves macd_div_* fields at root and inside strategy_variants', () => {
    const config = {
      macd_div_mode: 'all',
      macd_div_min_score: 65,
      macd_div_pivot_window: 3,
      strategy_variants: [
        {
          strategy_label: 'MacdDiv25 14 50',
          macd_div_mode: 'convergence',
          macd_div_min_score: 50,
          macd_div_pivot_window: 5,
        },
      ],
    }
    const sanitized = sanitizeSessionConfig(config)
    assert.strictEqual(sanitized.macd_div_mode, 'all')
    assert.strictEqual(sanitized.macd_div_min_score, 65)
    assert.strictEqual(sanitized.macd_div_pivot_window, 3)
    assert.strictEqual(sanitized.strategy_variants[0].macd_div_mode, 'convergence')
    assert.strictEqual(sanitized.strategy_variants[0].macd_div_min_score, 50)
    assert.strictEqual(sanitized.strategy_variants[0].macd_div_pivot_window, 5)
  })
})

describe('presetsAPI', () => {
  it('encodes special characters in preset names during delete requests', async () => {
    const deleteCalls = []
    const mockApi = {
      get: () => Promise.resolve({}),
      post: () => Promise.resolve({}),
      patch: () => Promise.resolve({}),
      delete: (url) => {
        deleteCalls.push(url)
        return Promise.resolve({ data: { success: true } })
      }
    }

    // Import or mock the presetsAPI to use the custom api instance, or we can inspect presetsAPI directly from module
    // Let's create presetsAPI wrapper or dynamically call client
    const { presetsAPI } = await import('./client.js')

    // We can also test by calling client's delete method. Since we exported presetsAPI, let's inject mock or intercept using axios mock, or test the function directly:
    // To ensure zero side-effects, let's verify that deleting names with % and spaces are encoded.
    // Instead of altering the global axios instance, we can verify presetsAPI.delete exists and constructs the URL correctly by mock-intercepting:
    const originalDelete = presetsAPI.delete
    try {
      let requestedUrl = ''
      // Mock the default exported axios/api client
      const defaultClient = (await import('./client.js')).default
      const originalAxiosDelete = defaultClient.delete
      defaultClient.delete = (url) => {
        requestedUrl = url
        return Promise.resolve({ data: { success: true } })
      }

      await presetsAPI.delete('Scalp High Vol [9,21] > 2.5%')
      assert.equal(requestedUrl, '/presets/Scalp%20High%20Vol%20%5B9%2C21%5D%20%3E%202.5%25')

      defaultClient.delete = originalAxiosDelete
    } finally {
      presetsAPI.delete = originalDelete
    }
  })

  it('normalizes railway.app URLs properly for production environments', () => {
    const rawUrl = 'backend-production.up.railway.app'
    assert.equal(normalizeUrl(rawUrl, 'https'), 'https://backend-production.up.railway.app')
    assert.equal(normalizeUrl('https://backend-production.up.railway.app/'), 'https://backend-production.up.railway.app')
    assert.equal(normalizeUrl('wss://backend-production.up.railway.app/session/ws'), 'wss://backend-production.up.railway.app/session/ws')
  })
})

describe('Efficiency Ratio settings save and reload', () => {
  const makeConfig = (updated) => ({
    er_filter_enabled: !updated,
    er_filter_period: updated ? 14 : 20,
    er_filter_min_threshold: updated ? 0.6 : 0,
    er_filter_directional: updated,
    er_filter_mode: updated ? 'completed' : 'live',
    er_ranking_boost_enabled: updated,
    strategy_variants: [{
      strategy_label: 'Variant A',
      er_filter_enabled: updated,
      er_filter_period: updated ? 12 : 8,
      er_filter_min_threshold: updated ? 0 : 0.4,
      er_filter_directional: !updated,
      er_filter_mode: updated ? 'live' : 'completed',
      er_ranking_boost_enabled: !updated,
    }],
  })

  function mockConfigStorage(t, writeRoutes, readRoute) {
    initializeAuth()
    const originalAdapter = api.defaults.adapter
    t.after(() => { api.defaults.adapter = originalAdapter })
    let storedConfig

    api.defaults.adapter = async (request) => {
      const route = request.method + ' ' + request.url
      if (writeRoutes.includes(route)) {
        storedConfig = JSON.parse(request.data).config
      } else {
        assert.equal(route, readRoute)
      }
      return {
        config: request,
        status: 200,
        headers: { 'content-type': 'application/json' },
        data: JSON.stringify([{ config: storedConfig }]),
      }
    }
  }

  it('preserves settings on session start and update, including variants', async (t) => {
    mockConfigStorage(t, ['post /session/start', 'patch /session/paper-session'], 'get /session/list')
    await sessionAPI.start(makeConfig(false), true, 'paper-session')
    assert.deepEqual((await sessionAPI.list()).data[0].config, makeConfig(false))

    await sessionAPI.update('paper-session', makeConfig(true))
    assert.deepEqual((await sessionAPI.list()).data[0].config, makeConfig(true))
  })

  it('preserves settings on preset creation and update, including variants', async (t) => {
    mockConfigStorage(t, ['post /presets', 'patch /presets/ER%20test'], 'get /presets')
    await presetsAPI.save('ER test', makeConfig(false))
    assert.deepEqual((await presetsAPI.list()).data[0].config, makeConfig(false))

    await presetsAPI.patch('ER test', makeConfig(true))
    assert.deepEqual((await presetsAPI.list()).data[0].config, makeConfig(true))
  })
})

describe('formatApiErrorMessage & sessionAPI.start timeout', () => {
  it('passes extended 60s timeout to axios on sessionAPI.start', async () => {
    const postCalls = []
    const mockApi = {
      post: (url, body, opts) => {
        postCalls.push({ url, body, opts })
        return Promise.resolve({ data: { strategyId: 'abc123' } })
      },
      get: () => Promise.resolve({}),
      patch: () => Promise.resolve({}),
      delete: () => Promise.resolve({}),
    }
    const customSessionAPI = createSessionAPI(mockApi)
    await customSessionAPI.start({ scan_interval: '5m' }, true, 'sess-1')
    assert.equal(postCalls[0].opts?.timeout, 60000)
  })

  it('extracts actionable detail, message, timeout, and network errors cleanly', () => {
    assert.match(formatApiErrorMessage({ code: 'ECONNABORTED', message: 'timeout of 15000ms exceeded' }), /timed out/i)
    assert.match(formatApiErrorMessage({ code: 'ERR_NETWORK', message: 'Network Error' }), /Network Error/i)
    assert.equal(
      formatApiErrorMessage({ response: { status: 400, data: { message: 'Invalid config', detail: [{ message: 'EMA period invalid' }] } } }),
      'Invalid config: EMA period invalid'
    )
    assert.equal(
      formatApiErrorMessage({ response: { status: 409, data: { message: 'Session already running' } } }),
      'Session already running'
    )
    assert.equal(
      formatApiErrorMessage({
        response: {
          status: 400,
          data: {
            message: [
              'Preset name can only contain safe chars []',
              'config.Strategy label can only contain safe chars []',
            ],
            error: 'Bad Request',
          },
        },
      }),
      'Preset name can only contain safe chars []; Strategy label can only contain safe chars []'
    )
    assert.equal(formatApiErrorMessage(null, 'Fallback msg'), 'Fallback msg')
  })
})


describe('cost-aware backtest requests', () => {
  it('defaults new backtests to live replay and preserves explicit legacy and cost overrides', async () => {
    const calls = [];
    const custom = createSessionAPI({
      post: async (url, body) => { calls.push({url,body}); return {data:{}}; },
    });
    await custom.backtest({config:{scan_interval:'1d', unsupported_field:'omit'}});
    await custom.backtest({config:{scan_interval:'1d'}, liveParity:false});
    await custom.backtest({config:{scan_interval:'1d'}, liveParity:true, feePctPerSide:0.05,
      slippagePctPerSide:0.15, replayInterval:'5m'});
    assert.deepEqual(calls.map(call => call.url), Array(3).fill('/session/backtest'));
    assert.deepEqual(calls[0].body, {liveParity:true,config:{scan_interval:'1d'}});
    assert.equal(calls[1].body.liveParity,false);
    assert.equal(calls[2].body.slippagePctPerSide,0.15);
    assert.equal(calls[2].body.replayInterval,'5m');
  });
});
