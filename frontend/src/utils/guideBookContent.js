/**
 * Single source of truth for the Momentum Trading Terminal Guide Book:
 * - Structured chapters, step-by-step tutorials, worked numeric examples, and checklists
 * - Self-contained print/PDF-ready HTML Guide Book generator (works offline)
 * - Clean Markdown (.md) handbook generator
 * - Safe client-side download helper (no window.open)
 */

export const GUIDE_BOOK_META = {
  title: 'Momentum Trading Terminal — Strategy & Operations Guide Book',
  shortTitle: 'Trading Guide Book',
  subtitle: 'Tutorials, Worked R:R Examples, Conditional Widget Reference & Live Exchange Safety',
  fileBaseName: 'Momentum-Trading-Guide-Book',
  staticHtmlPath: '/momentum-trading-guide-book.html',
};

export const GUIDE_BOOK_CHAPTERS = [
  {
    id: 'quickstart',
    number: '01',
    title: 'Quickstart & Engine Architecture',
    summary: 'How Paper, Testnet, and Live modes isolate state, how position sizing calculates dollar risk, and how to run your first validated session.',
    sections: [
      {
        heading: '1.1 Safe Progression: Paper → Testnet → Live',
        paragraphs: [
          'Every trading mode maintains isolated sessions, closed trade histories, and Anti-Whipsaw lockouts so testing in Paper mode never contaminates Live metrics.',
          'Start every new strategy or config variant in Paper mode for at least 20–30 closed trades so Review Analysis can produce a reliable statistical MFE curve before deploying capital.',
        ],
        steps: [
          'Switch to Paper mode using the Engine Switch in the header and open Strategy Config.',
          'Define fixed dollar risk per trade (risk_usdt) — for example $25 or $50 — and confirm Stop-Loss bounds (sl_min_pct and sl_max_pct).',
          'Choose 1–2 complementary entry signals (e.g., HTF Breakout + Engulfing, or Knife Catch) and avoid stacking 4+ redundant filters that starve trade frequency.',
          'Launch a session and inspect the Live Condition Widgets to confirm signals arm, pass, or block exactly as expected.',
        ],
      },
      {
        heading: '1.2 Risk-First Position Sizing Formula',
        paragraphs: [
          'Position quantity is derived from your dollar risk budget and structural stop distance — never arbitrary margin guesswork:',
        ],
        example: {
          title: 'Worked Example: Calculating Position Size from Risk',
          meta: 'Long SOLUSDT · Risk = $50 · Entry = $180.00 · Structural SL = $177.30 (1.50%)',
          columns: ['Parameter', 'Formula', 'Result'],
          rows: [
            ['Stop Distance ($)', '|Entry − SL| = |$180.00 − $177.30|', '$2.70 / SOL'],
            ['Stop Distance (%)', '$2.70 / $180.00 × 100', '1.50%'],
            ['Quantity', 'risk_usdt / Stop Distance ($) = $50 / $2.70', '18.51 SOL'],
            ['Notional Value', '18.51 × $180.00', '$3,331.80'],
            ['1R Target Price', '$180.00 + (1 × $2.70)', '$182.70 (+$50)'],
            ['3R Target Price', '$180.00 + (3 × $2.70)', '$188.10 (+$150)'],
          ],
          note: 'Safety cap: if auto_scale_min_notional bumps a tiny position to meet exchange minimum notional, the engine enforces a hard 3× intended dollar risk ceiling.',
        },
      },
    ],
  },
  {
    id: 'widgets',
    number: '02',
    title: 'Reading Conditional Widgets & Signal Gates',
    summary: 'Visual guide to reading the Cockpit header, 6-stage pipeline, header vs. dial percentages, Engulfing Max Expansion Cap, Close Confirm pullbacks, MACD troughs, Div/Conv scores, ±0% magnitude gates, and Multi-Gate signals.',
    sections: [
      {
        heading: '2.1 Reading the Cockpit Header, 6-Stage Strip & Live Scanner',
        paragraphs: [
          'The Strategy Cockpit gives a top-to-bottom diagnostic view of what your strategy is waiting on before placing an order. Header metrics track isolated session Active P&L, Risk & Slots (open positions / max slots, live portfolio risk % vs cap, and $/trade), Win Rate, and Profit Factor against your configured goals.',
          'Directly beneath the summary bar, tabs switch between Rules, Log, Perf, Live (all tracked pairs with live readiness %), Snaps (saved condition snapshots), and TF Sync (showing loaded timeframes such as 10/10 TF).',
        ],
        table: {
          columns: ['Cockpit Element', 'What It Shows', 'How To Read It'],
          rows: [
            ['Stage 1/6 → 6/6 Strip', 'Current pipeline stage plus fired signal fraction (e.g., Stage 2/6 · Signals · 5/7 Fired).', 'Stages advance sequentially: Regime/Gate → Signal Setup → Trigger Arms → Risk/SL Check → Order Execution → Position Management.'],
            ['Auto / Cycle / Pin', 'Controls which candidate pair populates the Entry Conditions dial stack.', 'Auto locks onto the closest candidate; Cycle rotates through active candidates; Pin freezes one pair (e.g., Pinned on NOT) even if another rises higher.'],
            ['Live Pair Chips', 'Each monitored symbol paired with its current opportunity readiness % (e.g., MON 12%, NOT 69%).', 'Gives an instant ranking across the whole watchlist so you can spot which pair is warming up next.'],
            ['Recent Skips', 'Most recent rule rejections emitted during evaluation (with exact numeric cause).', 'Explains why a pair is sitting at 0% — e.g., Red bar count is 9 (Entry Window: 1–2) or MACD zero-line troughs is #4 (Max: 2).'],
          ],
        },
      },
      {
        heading: '2.2 Header Readiness % vs. Entry Conditions Dial % (ALL / ANY / COMBO)',
        paragraphs: [
          'You will sometimes see two different percentages for the exact same candidate — for example, Closest candidate: NOTUSDT (69% ready) in the header chip alongside NEAR · 88% on the Entry Conditions composite dial. Both numbers measure proximity to entry accurately, using two complementary scales:',
        ],
        example: {
          title: 'Worked Reading: Why Header Shows 69% While Dial Shows 88% (or 12%)',
          meta: 'NOTUSDT · ema_dual gap = -0.37% | MONUSDT · ALL mode with 5/7 signals PASS and macd_impulse at 12%',
          columns: ['Readout Location', 'How It Calculates %', 'What It Tells You'],
          rows: [
            ['Header / Live Chip (e.g., 69%)', 'Weighted opportunity proximity curve across pending signals (emphasizes final approach steepness).', 'Cross-pair watchlist rank: a 0.37% EMA gap scores ~69% ready so you can compare NOT against every other coin.'],
            ['Composite Dial in ALL Mode (e.g., 88% or 12%)', 'Equals the single weakest pending signal scaled against its local tolerance band (e.g., -0.37% inside a 3% scale = 88%).', 'Strict bottleneck check: in ALL mode, even if 5/7 signals PASS and Div/Conv is 60/65 pts, macd_impulse at 12% holds the composite at 12%.'],
            ['Composite Dial in ANY / COMBO Mode', 'ANY tracks the strongest qualifying branch; COMBO combines REQ (mandatory) and OPT (weighted) signals.', 'Lets you separate hard structural requirements from optional confluence boosters.'],
            ['GATE Cards (Scanner & SL Check)', 'Non-directional pre-checks rendered above/below signal cards (e.g., Scanner ±0.00%, SL Check 0.37% / 0.80% max).', 'Shows whether volatility and stop-loss room allow trading; Action previews ENTER LONG · SL · R:R ladder before entry triggers.'],
          ],
          note: 'Watch the Action & Anti-Whipsaw footer beneath Composite: "Action: ENTER LONG · 0.37% SL (46% max) · 2–20R ladder" previews the exact order template that will fire once the last bottleneck signal turns PASS.',
        },
      },
      {
        heading: '2.3 Engulfing Pattern & Max Expansion Cap',
        paragraphs: [
          'The Engulfing strip tracks three live requirements in sequence: (1) streak candles building toward the target count, (2) engulfing breakout above/below the trigger extreme plus optional Volume confirmation (Vol ✓ / ✕), and (3) the Max Expansion Cap meter (engulfing_max_expansion_pct).',
          'Why the Max Expansion Cap matters: if a sudden spike pushes price +2.10% beyond the engulfing reference while your cap is 1.50%, chasing that candle gives poor risk/reward. The widget flips to OVER CAP (blocked) and stops entry even if the engulfing level and volume both passed.',
        ],
        example: {
          title: 'Worked Example: Engulfing Max Cap Behavior',
          meta: 'ETHUSDT Long · Engulfing Trigger = $3,000 · engulfing_max_expansion_pct = 1.5%',
          columns: ['Live Price', 'Expansion %', 'Cap Meter', 'Widget State'],
          rows: [
            ['$2,994', '0.00%', '0% of 1.5% cap', 'ARMED — waiting for break above $3,000'],
            ['$3,024', '+0.80%', '53% used (0.70% room)', 'PASS — clean entry inside cap'],
            ['$3,045', '+1.50%', '100% used (edge)', 'PASS — exact cap boundary'],
            ['$3,063', '+2.10%', '140% (BLOCKED)', 'OVER CAP — entry rejected to prevent chasing'],
          ],
          note: 'When engulfing_max_expansion_pct is set to 0, the meter explicitly displays "Cap Off" so you know expansion is uncapped.',
        },
      },
      {
        heading: '2.4 Reading Live Signal Telemetry: Close Confirm, MACD Troughs, Div/Conv & ±0% Gates',
        paragraphs: [
          'Individual signal cards show two rows of truth: the top Live / Target comparison with signed delta (Past target vs. To go), and a specialized telemetry strip below explaining candle-close state, sub-gates, or magnitude rules.',
        ],
        table: {
          columns: ['Card Pattern', 'Live Example Reading', 'Exact Meaning'],
          rows: [
            ['Close Confirm · CONFIRMED + ↻ Pullback', 'Closed: $0.008374 > EMA $0.0083636 (✓) | Live: $0.0083403 < $0.0083605 (↻ Pullback -0.24%)', 'The previous closed candle confirmed above the EMA so the Close Confirm rule is PASS for this bar, while live intra-bar price has pulled back below the live EMA value.'],
            ['Close Confirm · ⏳ Wait close', 'Live crossed target, but Closed row still shows pre-cross bar.', 'Intra-bar price satisfies the rule, but entry waits for the candle close countdown (e.g., 2m 06s) to prevent fakeouts.'],
            ['MACD Impulse / PBC Troughs & Micro-Histogram', 'Troughs · EMA(14/50) 5m #2 / 2 | Live / Target -0.0000060 / -0.0000062', 'Counts zero-line MACD troughs since the EMA(14/50) anchor cross (#3+ triggers a Skip). Micro-values format up to 7 significant decimals so negative histogram slope improvement (-0.0000060 > -0.0000062) is clearly visible.'],
            ['MACD Div / Conv Score Card', 'Regular Div · 5b ago · 60/65 pts (NEAR · -5.00pts)', 'Identifies the active divergence/convergence pattern and bar freshness, plus how many pattern-strength points remain to hit the threshold.'],
            ['Magnitude Gates at ±0.00% (Scanner / momentum_pct)', 'Target ±0% · Live -0.2200% → PASS · Past target +0.22%', 'A ±0% threshold tests absolute magnitude (|-0.22%| >= 0%), so negative dips pass volatility checks while directional cards (EMA Dual, MACD PBC) enforce LONG/SHORT side.'],
          ],
        },
      },
      {
        heading: '2.5 Multi-Gate Signals Quick Reference',
        paragraphs: [
          'Each complex indicator exposes its internal sub-gates directly beneath the primary dial so you never wonder why a seemingly close signal did not fire:',
        ],
        table: {
          columns: ['Signal Widget', 'What Is Visualized', 'Common "Why Didn’t It Enter?" Clue'],
          rows: [
            ['HTF Breakout Ladder', '1:1 proportional price ladder showing Entry/Current, Breakout Level, Structural SL, and Max Cap (or Cap Off).', 'Price crossed the breakout line, but SL Check exceeded sl_max_pct or price exceeded breakout cap.'],
            ['MACD PBC / Impulse', 'Live histogram sparkline + 2-column sub-gate grid (Trend EMA, Pullback, Slope, Window, 2nd Engulf, Troughs #/Max).', 'Histogram color is right, but Window, 2nd Engulf, Slope, or Troughs after EMA cross is holding the card in WAITING.'],
            ['MACD Div / Conv', 'Pattern category (Regular Div / Hidden Div / Convergence), freshness age (bars ago vs window), and score progress (pts).', 'Pattern was detected earlier, but barsAgo exceeded the fresh window or score is just under the min points threshold (e.g., 60/65 pts).'],
            ['Knife Catch', 'Dual independent gates: ROC % drop/spike AND Wick % rejection ratio.', 'ROC % hits 100%, but Wick % has not met wick_threshold yet (dial is intentionally capped below 100%).'],
            ['Supertrend / EMA Close', 'Mode (Trend vs Crossover / Close Confirm), Closed vs Live alignment, WAIT CLOSE countdown, and STALE crossover flag.', 'Live candle flipped green, but closed candle has not confirmed yet (WAIT CLOSE), or crossover already happened earlier (STALE).'],
            ['Trigger Candle Exit', 'Boundary side, evaluation mode (Close vs Wick), candle offset (±N), buffer %, and Lock SL vs Close action.', 'Exit condition fired, but remaining confirmation delay countdown has not reached 0s yet.'],
          ],
        },
      },
    ],
  },
  {
    id: 'multi-r',
    number: '03',
    title: 'Tutorial: Multi-R Trend Trading vs. Dynamic R:R Ratchets',
    summary: 'Three complete worked strategy tutorials showing when wide trailing runners beat tight ratchets — and when quick harvesting wins.',
    sections: [
      {
        heading: '3.1 Tutorial A — Trend Runner (Wide Trail / Delayed Ratchet)',
        paragraphs: [
          'Best for: HTF Breakout, Engulfing + Trend, Supertrend, and EMA Cross strategies where 15–25% of trades produce 5R to 15R+ trend extensions.',
          'Key mistake to avoid: moving stop-loss to Breakeven at +0.5R or +1.0R on volatile trend breakouts. Normal retests wick you out at 0R right before the 8R trend leg.',
        ],
        example: {
          title: 'Worked Comparison: 30 Trades ($50 Risk) on a Fat-Tail Trend Strategy',
          meta: '20 losses (-1R), 5 scratches/small wins, 5 runners reaching 8R–12R MFE (P90 = 9.2R, Median = 1.4R)',
          columns: ['Exit Style', 'Outcome on 5 Runners', 'Net R (30 Trades)', 'Net PnL ($50/R)'],
          rows: [
            ['Tight Ratchet (BE @ 0.8R, Lock 1R @ 1.8R)', '4 wicked out at 0R–1R on retest; 1 hits 4R', '-13.0R', '-$650'],
            ['Fixed 2.0R Take Profit', 'All 5 harvested at +2.0R (+10R total)', '-7.5R', '-$375'],
            ['Delayed Ratchet [1.8, 3.5, 7.0] + 2× MAE Trail', '1 stopped at 0R, 2 trail @ 4.5R, 2 ride @ 8.5R', '+11.0R', '+$550'],
          ],
          note: 'Notice how the exact same entry signals turn from losing (-$650) to strongly profitable (+$550) simply by matching exit room to a fat right-tail MFE distribution.',
        },
      },
      {
        heading: '3.2 Tutorial B — Dynamic R:R Ratchet Ladder (Swing / Momentum)',
        paragraphs: [
          'Best for: MACD PBC, MACD Divergence/Convergence, and mid-timeframe momentum strategies where MFE clusters reliably between 1.5R and 4.0R before mean-reverting.',
          'Configure live_rr_sequence (trigger rungs) and exit_rr_sequence (locked SL rungs) so each milestone locks meaningful profit while staying outside normal candle noise.',
        ],
        example: {
          title: 'Worked Step-Through: Ladder [1.2R, 2.2R, 3.8R] → Lock [0R, 0.8R, 1.8R]',
          meta: 'Long BTCUSDT · Entry = $90,000 · Initial SL = $89,100 (1R = $900) · Risk = $50',
          columns: ['Milestone Reached', 'Live Price', 'Action (Cancel-then-Replace SL)', 'Locked Floor'],
          rows: [
            ['Entry Filled', '$90,000', 'Initial Algo SL armed at $89,100', '-1.0R (-$50)'],
            ['Hits +1.2R', '$91,080', 'SL ratchets to Breakeven ($90,000)', '0.0R ($0)'],
            ['Hits +2.2R', '$91,980', 'SL ratchets to +0.8R ($90,720)', '+0.8R (+$40)'],
            ['Hits +3.8R', '$93,420', 'SL ratchets to +1.8R ($91,620)', '+1.8R (+$90)'],
          ],
          note: 'The In-Position Runway widget plots each ratchet trigger rung (R1, R2, R3) and any trailing activation level directly on the live price bar.',
        },
      },
      {
        heading: '3.3 Tutorial C — Quick Harvest (Knife Catch / Mean Reversion)',
        paragraphs: [
          'Best for: Knife Catch volatility fades and short-timeframe exhaustion scalps where sharp snaps revert quickly and rarely extend past 2R.',
          'Use tight auto-ratchets (knife_auto_ratchet_be_rr = 0.5, knife_auto_ratchet_lock_rr = 1.0) or a Fixed TP aligned with the Balanced / Conservative MFE peak.',
        ],
        steps: [
          'Enable knife_catch with both ROC % (e.g., 3.0% move over 5 candles) and Wick % (e.g., 0.35% rejection wick).',
          'Set tp_mode to fixed at the Balanced MFE peak (typically 1.1R–1.6R) or use aggressive early BE lock at 0.5R.',
          'Review the Optional Multi-R Verdict after 20+ closed trades: if P90 MFE stays under 2.2R, stick with Quick Harvest rather than trying to force trend runners.',
        ],
      },
    ],
  },
  {
    id: 'review-analysis',
    number: '04',
    title: 'Tutorial: Review Analysis & Optional Multi-R Verdicts',
    summary: 'How to interpret the MFE optimization curve, Breakeven Dynamics, Oscillation Rate, Hit Rate Ratio, and when to apply or dismiss Optional Multi-R recommendations.',
    sections: [
      {
        heading: '4.1 Reading the Optional Multi-R Verdict',
        paragraphs: [
          'In History → Analytics → RR Optimization, the Optional Multi-R Verdict inspects each strategy’s closed-trade MFE distribution and signal archetype to recommend one of three exit blueprints: Trend Runner · Wide Trail, Dynamic R:R Ratchet Ladder, or Quick Harvest · Fixed TP.',
          'It is strictly opt-in: clicking "Apply to Draft" stages the suggested parameters into your editable draft config without touching any running live session, and you can dismiss it anytime if it does not match your intent for that strategy.',
        ],
        table: {
          columns: ['Metric', 'Formula / Meaning', 'How to Act on It'],
          rows: [
            ['Tail Ratio (P90 / P50)', '90th percentile MFE divided by Median MFE.', '>= 2.1x signals fat-tail winners (favor Wide Trail / delayed BE). < 1.65x signals flat tail (favor Quick Harvest).'],
            ['≥3R Runner Share', '% of total positive MFE produced by trades reaching ≥3R.', '>= 45% means cutting runners early destroys your edge.'],
            ['Oscillations (%)', '% of milestone trades (≥0.5R) that retraced significantly before exit.', 'High oscillation (>45%) + high P90 MFE means early ratchets are getting wicked out by noise.'],
            ['Realization (%)', 'Sum of Exit R divided by Sum of Peak MFE on milestone trades.', 'Under 40% means you are giving back too much peak profit — tighten trail or add a mid-rung lock.'],
            ['BE Efficiency & BE Time', '% of trades reaching breakeven and average minutes to get there.', 'Guides recommendedBreakevenTimeoutCandles and exit signal confirmation delay.'],
            ['Hit Rate Ratio', 'Recent Win Rate ÷ Baseline Win Rate.', '>= 1.15x = expansion regime (+1 trade/period); <= 0.85x = contraction (throttle frequency).'],
          ],
        },
      },
      {
        heading: '4.2 Sample Size Discipline',
        paragraphs: [
          'A single lucky 10R trade out of 8 trades will skew Tail Ratio upward. Always check the confidence label on the Multi-R Verdict before adopting changes:',
        ],
        steps: [
          '5–19 closed trades (Preliminary): Observe only; gather more sample data in Paper or small size.',
          '20–29 closed trades (Moderate): Safe to test the optional suggestion as a separate Strategy Variant alongside your baseline.',
          '30+ closed trades (High Confidence): Strong statistical signal; compare variant PnL and Profit Factor over the next cycle before promoting to Live.',
        ],
      },
    ],
  },
  {
    id: 'safety',
    number: '05',
    title: 'Risk Controls, Anti-Whipsaw & Exchange Safety',
    summary: 'Built-in structural safeguards for Binance Futures execution, rate-limit protection, and pre-Live go-live checklist.',
    sections: [
      {
        heading: '5.1 Capital Protection Architecture',
        paragraphs: [
          'Stop-Loss protection uses the Binance Algo Conditional Order API as primary with automatic STOP_MARKET (explicit LOT_SIZE quantity + closePosition) fallback if unsupported.',
          'All SL ratchets execute via Cancel-then-Replace with automatic rollback to the previous protective SL if the replacement fails, plus a 0.01% minimum price delta guard to conserve order rate limits.',
          'Closing a trade always attempts to flatten the position first before canceling protective SLs, re-arming the SL immediately if illiquidity or PERCENT_PRICE blocks the close. After 5 failed close attempts with exponential backoff, the trade is flagged close_blocked with a high-visibility alert banner.',
        ],
      },
      {
        heading: '5.2 Pre-Live Go-Live Checklist',
        steps: [
          'Verify 20–30+ Paper trades with positive Profit Factor (> 1.25) and acceptable max drawdown.',
          'Confirm sl_min_pct and sl_max_pct match the asset’s normal volatility so structural SL checks reject abnormally wide stops.',
          'Check Anti-Whipsaw settings (cooldown candles / minutes) in Live mode — remember Live and Paper Anti-Whipsaw locks are isolated.',
          'Ensure WebSocket User Data Stream is healthy (zero REST polling fallbacks; fail-fast lifecycle protects IP reputation).',
          'Start Live with conservative risk_usdt until at least 10 live fills confirm slippage and fee drag match Paper expectations.',
        ],
      },
    ],
  },
  {
    id: 'troubleshooting',
    number: '06',
    title: 'Troubleshooting & Status Reference',
    summary: 'Fast diagnostic lookup for every badge and gate status shown in the Cockpit, Condition Widgets, and Alerts.',
    sections: [
      {
        heading: '6.1 Condition Widget & Engine Status Cheat Sheet',
        table: {
          columns: ['Status / Label', 'Exact Meaning', 'What To Do'],
          rows: [
            ['OVER CAP', 'Engulfing or HTF Breakout expansion exceeded max_expansion_pct.', 'Intended protection against chasing. Raise max_expansion_pct only if backtests show extended breakouts still work.'],
            ['WAIT CLOSE', 'Live candle satisfies EMA Close or Supertrend, but closed candle has not confirmed yet.', 'Wait for the candle countdown timer to finish; prevents intra-bar wick fakeouts.'],
            ['ALREADY CROSSED / STALE', 'Crossover signal occurred earlier; current bar is not a fresh cross.', 'Wait for the next fresh crossover event or switch Supertrend to Trend mode if you want continuation entries.'],
            ['WARMING', 'Insufficient klines loaded for lookback SL or EMA period (e.g., 0/28 candles).', 'Wait for sequential kline warmup to complete (jittered to protect exchange IP weight).'],
            ['SL CHECK BLOCKED', 'Calculated structural SL distance is below sl_min_pct or above sl_max_pct.', 'Normal risk filter. Adjust sl_max_pct or sl_out_of_bounds_action if too restrictive.'],
            ['CLOSE CONFIRMED · ↻ PULLBACK', 'Previous bar closed past EMA (PASS), while live price is momentarily back inside EMA.', 'Normal intra-bar pullback behavior; the card stays PASS until a candle actually closes on the wrong side.'],
            ['TROUGHS # > MAX / WINDOW SKIP', 'MACD zero-line troughs after EMA(14/50) cross or red-bar count exceeded configured entry cap.', 'Intentional anti-late-entry protection visible in Recent Skips; wait for a fresh EMA reset or adjust Max Troughs / Window.'],
            ['CLOSE BLOCKED / ILLIQUID', '5 automated close attempts failed (e.g., PERCENT_PRICE / thin book).', 'Inspect position immediately on exchange and close manually or via limit order; protective SL remains armed.'],
            ['API 418 / 429 ALERT', 'Exchange IP rate-limit warning or temporary ban detected.', 'Pause restarts, keep Eco Mode enabled, and let the cooldown timer expire automatically.'],
          ],
        },
      },
    ],
  },
  {
    id: 'what-if',
    number: '07',
    title: 'What-If Timelines & Candlestick Diff Replay',
    summary: 'How to branch equity curves from custom points (including drawdown peaks), test alternate entry signals via Market Replay, compare pinned timelines, and inspect entry/exit candlestick diffs.',
    sections: [
      {
        heading: '7.1 Choosing Filter Replay vs. Market Replay',
        paragraphs: [
          'Open the What-If simulator from the Strategy Performance Overlay chart toolbar. Two complementary modes keep simulations both instant and accurate:',
        ],
        table: {
          columns: ['Mode', 'Speed & Scope', 'Best Used For'],
          rows: [
            ['Filter Replay', 'Instant (0ms, client-side over closed trades)', 'Testing stricter Logic (ALL/ANY), Side (Long/Short), Required/Excluded observed signals, Cap Respected, Min Score, TP Cap, SL Floor, Breakeven Ratchet, or Risk Scaling.'],
            ['Market Replay', 'Streaming candle replay scoped from Branch Point to End', 'Adding brand-new entry signals (such as EMA Dual, EMA Dual Cross, or Supertrend), switching timeframes, or changing SL % / TP R:R across top traded pairs.'],
          ],
        },
      },
      {
        heading: '7.2 Branching from a Custom Point & Pinning Alternate Timelines',
        paragraphs: [
          'Instead of re-running an entire strategy history, you can branch directly from the moment performance started slipping. All trades before the branch point remain locked to your Actual baseline while post-branch trades diverge cleanly on the same Y-axis.',
        ],
        steps: [
          'Click What-If on the Strategy Performance Overlay chart to open the simulator drawer.',
          'In the Branch Point bar, click an auto-detected preset (Drawdown Start, Drawdown Bottom, or Loss Streak Start) or click Pick on Chart and tap any point directly on the equity curve.',
          'Configure rules in Filter Replay or switch to Market Replay to add/remove entry signals (for example, toggling EMA Dual and selecting Logic ALL or ANY) and click Run Market Replay.',
          'Click Pin Timeline (up to 3 pinned timelines) to keep multiple counterfactual curves on the chart with side-by-side PnL, Delta, Win Rate, Avg R, and Max Drawdown metrics.',
          'Click Stage Draft whenever a scenario beats baseline to carry the validated rule changes into Strategy Config.',
        ],
      },
      {
        heading: '7.3 Inspecting Symbols & Entry/Exit Candlestick Diffs',
        paragraphs: [
          'Click any timeline row in the Alternate Timelines table to focus it, then switch to the Symbols tab to see which pairs gained or lost the most under that scenario. Clicking a symbol jumps straight into the filtered Timeline tab.',
          'Click Candles on any trade diff row (or the Candles button in the chart readout strip) to open the lazy-loaded Candlestick Diff Viewer: solid markers show Actual execution while dashed violet levels, diamond markers, and crossed skip rings show the What-If alternate entry, exit, or avoided trade.',
        ],
      },
    ],
  },
  {
    id: 'lln-low-risk',
    number: '08',
    title: 'Law of Large Numbers, Low Risk & Expectancy Math',
    summary: 'Mathematical proof of how high trade count (LLN) and very low fractional risk protect thin edges from volatility drag, collapse drawdown risk exponentially, scale across slots — plus the underlying conjectures, fee-drag limits, and recommended tuning workflow.',
    sections: [
      {
        heading: '8.1 Strong Law of Large Numbers (LLN) & Required Sample Size',
        paragraphs: [
          'Let each closed trade produce a net R-multiple R_i = Net PnL_i / Initial Risk_i with true mean expectancy μ_R = p·W − (1 − p)·L − c_R and standard deviation σ_R. By the Strong Law of Large Numbers, the sample mean R̄_N = (1/N)·Σ R_i converges almost surely to μ_R as N → ∞, with standard error σ_R / √N and t-statistic Z_N = √N · (μ_R / σ_R).',
          'Critical No-Free-Edge rule: neither high trade count nor tiny position size can turn μ_R ≤ 0 into a positive strategy. Small risk slows losses per trade, but if μ_R ≤ 0 after fees, LLN guarantees convergence toward zero or negative expectancy. Once μ_R > 0, however, large N and low risk unlock statistical certainty and geometric compounding.',
        ],
        table: {
          columns: ['Quantity', 'Formula', 'What It Proves'],
          rows: [
            ['Net Expectancy (μ_R)', 'p·W − (1 − p)·L − c_R', 'Must exceed 0 after fees/slippage (c_R); LLN cannot rescue μ_R ≤ 0.'],
            ['Signal-to-Noise (Z_N)', '√N · (μ_R / σ_R)', 'Confidence grows with √N — doubling edge is worth 4× more trades.'],
            ['95% Confidence Sample (N_95)', '(1.96 · σ_R / μ_R)²', 'Thin PF 1.04 (μ_R ≈ +0.019R) needs ~7,000 trades; PF 1.35 (μ_R ≈ +0.15R) needs ~150–300 trades.'],
          ],
        },
      },
      {
        heading: '8.2 Geometric Compounding, Volatility Drag & Why Low Risk Matters',
        paragraphs: [
          'Because live capital compounds multiplicatively — W_N = W_0 · ∏ (1 + f·R_i) at fractional risk f per trade — LLN governs the average log-growth rate g(f) = E[ln(1 + f·R_i)] ≈ f·μ_R − ½·f²·σ_R².',
          'Notice the scaling asymmetry: expected return grows linearly in f, while volatility drag grows quadratically in f². Drag consumes 0% of your edge only as f → 0, reaches 50% at full Kelly f* ≈ μ_R / σ_R², and consumes 100% of your edge at 2·f* = 2·μ_R / σ_R² (above which g(f) turns negative and LLN drives equity toward zero even when Profit Factor > 1).',
        ],
        example: {
          title: 'Worked Proof: Small Positive Edge (μ_R = +0.04R, σ_R = 1.0R, PF = 1.083, Kelly f* = 4.0%)',
          meta: 'Compounding growth g(f) ≈ f·μ_R − ½·f²·σ_R² and 10% drawdown probability P(DD ≥ 10%) ≈ exp(−2·f*·0.10 / f)',
          columns: ['Risk / Trade (f)', 'Kelly Multiple (f / f*)', 'Geometric Growth g(f) / trade', 'P(Max DD ≥ 10%)'],
          rows: [
            ['0.25%', '0.06× Kelly', '+0.0097% (97% edge efficiency)', '4.1%'],
            ['0.50%', '0.125× Kelly', '+0.0188% (94% edge efficiency)', '20.1%'],
            ['1.00%', '0.25× Kelly', '+0.0350% (88% edge efficiency)', '44.9%'],
            ['2.00%', '0.50× Kelly', '+0.0600% (75% edge efficiency)', '67.0%'],
            ['5.00% (Over-Kelly)', '1.25× Kelly', 'Unstable high-drag zone (>8% → negative)', '85.2%'],
          ],
          note: 'Because f sits in the denominator of the negative exponent exp(−2·f*·D / f), halving risk per trade squares your drawdown protection (e.g., dropping risk from 0.50% to 0.25% cuts 10%-drawdown odds from 20.1% to 4.1%).',
        },
      },
      {
        heading: '8.3 Multi-Slot Concurrency: Scaling LLN Across Uncorrelated Pairs',
        paragraphs: [
          'Running low per-trade risk (e.g., f = 0.25%–0.50%) inside a capped portfolio risk budget (e.g., max_total_risk_pct = 2.5% across 5 open slots) converts cross-pair scanning into an algebraic Sharpe multiplier.',
          'For M simultaneous trades with average pairwise correlation ρ ∈ [0, 1), portfolio drift scales by M while portfolio standard deviation scales by √(M · (1 + (M − 1)·ρ)), lifting portfolio Sharpe by √(M / (1 + (M − 1)·ρ)). With M = 5 and ρ = 0.25, Sharpe rises 1.58× and cuts required LLN convergence time by 2.5×.',
        ],
      },
      {
        heading: '8.4 Fee & Slippage Drag in R-Units (Stop Distance Scaling)',
        paragraphs: [
          'Before LLN can compound a thin edge, net expectancy μ_R must stay strictly above exchange friction. On Binance Futures (default 0.04% taker fee per side = 0.08% round-trip), fee cost measured in R-units scales inversely with structural stop-loss width s_SL:',
          'c_R = (Round-Trip Fee % + Slippage %) / s_SL. A 0.37% stop-loss turns a 0.08% round-trip fee into −0.216R per trade (plus slippage), whereas a 2.70% stop-loss incurs only −0.030R — over 7× smaller fee drag per unit of risk.',
        ],
      },
      {
        heading: '8.5 Underlying Conjectures & False Traps to Watch',
        paragraphs: [
          'Every mathematical theorem above rests on empirical conjectures about live market behavior. Understanding where those assumptions break keeps you from over-trusting backtests or ultra-thin Paper Profit Factors (1.01–1.05).',
        ],
        table: {
          columns: ['Conjecture / Assumption', 'Where Live Markets Break It', 'Defense in This Terminal'],
          rows: [
            ['Positive Net Drift (μ_R > 0)', 'PF 1.01–1.04 over 300–450 trades has Z ≈ 0.14–0.51 (noise range); live slippage can turn μ_R ≤ 0.', 'Require Paper PF ≥ 1.25–1.35 and positive Testnet validation before deploying Live capital.'],
            ['Stationarity (Constant μ_R)', 'Market regime shifts before a tiny edge can reach N_95 (~7,000 trades).', 'Raise μ_R via What-If + Multi-R Verdict so N_95 drops to 150–300 trades, and enable Regime Scaler.'],
            ['Low Correlation (ρ ≪ 1)', 'During BTC liquidation cascades, altcoin pairs spike to ρ → 0.85–0.95 simultaneously.', 'Keep max_total_risk_pct tight (1.5%–2.5%) even with 0.25%–0.50% per-trade risk.'],
            ['Bounded −1R Losses (Thin Tails)', 'Flash wicks or illiquid closes (close_blocked) cause −2R to −5R slippage shocks.', 'Avoid overly tight stops near book spread; honor SL bounds and monitor Risk Width Buckets.'],
            ['Execution Symmetry (Paper ≈ Live)', 'Paper fills underestimate spread crossing and queue priority as size grows.', 'Validate fee-adjusted R on Testnet/small Live size and keep initial risk conservative.'],
            ['False Trap: "Martingale + Tiny Start"', 'Finite bankrolls or reset caps still preserve negative/unchanged EV while concentrating tail blowups.', 'Prefer Fractional Kelly (0.25×), Cold Throttle, or Regime Scaler over Martingale on thin edges.'],
          ],
        },
      },
      {
        heading: '8.6 Recommendations: How to Give Your Strategy a Durable Edge',
        paragraphs: [
          'The optimal architecture pairs very low risk (which eliminates compounding drag and drawdown blowups) with deliberate expectancy amplification (which cuts the LLN sample requirement from thousands of trades down to a few hundred):',
        ],
        steps: [
          'Keep base risk very low (0.25%–0.50% per trade, or Fractional Kelly 0.25× capped at 0.25%–1.5%): once you are comfortably below 0.25× Kelly, variance drag drops under ~12% while drawdown probability collapses exponentially.',
          'Upgrade thin PF (1.01–1.05) before scaling Live: use History → RR Optimization (Multi-R Verdict) and What-If Timelines to widen Profit Factor toward ≥ 1.25–1.50 (μ_R ≥ +0.15R). Moving PF from 1.04 to 1.35 cuts N_95 statistical proof from ~7,000 trades to ~200 trades.',
          'Enforce a sensible Stop-Loss floor (sl_min_pct ≥ 0.8%–1.0% on fast timeframes) or inspect Risk Width Buckets in Analytics: if Tight (<0.6%) buckets underperform Medium (0.6%–1.5%), fee drag in R-units is eating your edge.',
          'Scale breadth instead of size: run 3–5 uncorrelated slots at 0.35%–0.50% each (max_total_risk_pct ≤ 2.5%) with Anti-Whipsaw enabled so you collect independent samples faster without concentrating correlated risk.',
          'Match exit style to your signal archetype: avoid forcing tight 0.67R harvests on trend strategies with fat right tails (P90/P50 ≥ 2.1×), and avoid wide trend trails on mean-reversion setups whose MFE peaks early.',
        ],
      },
      {
        heading: '8.7 Recommended Strategy Configs (LLN + Very Low Risk Blueprints)',
        paragraphs: [
          'Two validated Strategy Config blueprints put the LLN + Very Low Risk math into practice using exact engine parameters. Both enforce a hard stop-loss floor (to keep fee drag ≤ 0.10R), cap fractional risk well below 0.25× Kelly, and use delayed R:R ratchets so winners carry positive expectancy without starving sample throughput:',
        ],
        table: {
          columns: ['Blueprint Variant', 'Entry Confluence (ALL)', 'Stop-Loss & Time Stop', 'Exit Ladder & Risk Sizing'],
          rows: [
            ['Blueprint A: LLN Low-Risk Impulse (1h / 5m)', 'efficiency_ratio (1h, ≥0.35, dir) + atr_percentile (1h, 30–85%) + ema_dual (5m, 14/50) + macd_impulse (5m, window 1–2b, zero_trough ≤2)', 'lookback_low/high (5m, 5b) · sl_min_pct 0.80% / sl_max_pct 2.50% (reject) · MFE Time Stop 18b (<0.4R)', 'exp_rr_seq [1.5, 3.0, 6.0, 10.0] → Lock [0.0, 0.9, 2.5, 5.5] · risk_pct_per_trade 0.40% · fractional_kelly 0.25× (0.25%–0.75%) · 5 slots / 2.0% cap'],
            ['Blueprint B: High-WR Pullback Variant (1h)', 'ema_dual (1h, 5/9 + MACD filter 12/26/9) + macd_pbc (1h, EMA 50, LB 10, Cont 10) + atr_percentile (1h, 30–85%)', 'sl_min_pct 1.00% / sl_max_pct 3.00% (reject) · Anti-Whipsaw sl_only (1b on 1h)', 'exp_rr_seq [1.1, 2.0, 3.5] → Lock [0.0, 0.7, 1.5] (tp_ratio 5.0) · risk_pct_per_trade 0.35% · 4 slots / 1.5% cap'],
          ],
        },
        example: {
          title: 'Exact Parameter Reference: Blueprint A (LLN Low-Risk Impulse 1h/5m)',
          meta: 'entry_side: both · scan_interval: 1h · discovery_mode: volume · watchlist_size: 25 · scan_min_volume_usdt: 15000000',
          columns: ['SessionConfig Key', 'Recommended Value', 'Role in LLN & Risk Math'],
          rows: [
            ['enabled_signals / signal_logic', "['efficiency_ratio', 'atr_percentile', 'ema_dual', 'macd_impulse'] / 'all'", '4 non-redundant trend + volatility + momentum gates keep trade count healthy for LLN convergence.'],
            ['signal_timeframes', "{ efficiency_ratio: '1h', atr_percentile: '1h', ema_dual: '5m', macd_impulse: '5m' }", '1h regime filters paired with 5m impulse entry timing.'],
            ['signal_params (Regime & Entry)', 'er_min_threshold: 0.35, atr_pct_min: 30, atr_pct_max: 85, ema_fast: 14, ema_slow: 50, macd_impulse_max_entry_candle: 2, macd_max_pullbacks_after_ema_dual: 2', 'Rejects choppy sideways regimes and late #3+ MACD troughs without stacking duplicate filters.'],
            ['sl_min_pct / sl_max_pct / action', '0.80% / 2.50% / reject', 'Keeps 0.08% round-trip taker fee drag ≤ 0.10R per trade instead of −0.216R on 0.37% micro-stops.'],
            ['tp_mode / live_rr_sequence / exit_rr_sequence', "exp_rr_seq / [1.5, 3.0, 6.0, 10.0] / [0.0, 0.9, 2.5, 5.5]", 'Defers Breakeven to +1.5R to ride right-tail runners and target PF ≥ 1.30 (N_95 ≈ 175–250 trades).'],
            ['risk_pct_per_trade / risk_scaling_mode', '0.40% / fractional_kelly (0.25×, bounds 0.25%–0.75%)', 'Minimizes quadratic Kelly volatility drag and automatically throttles down during cold runs.'],
            ['max_open_trades / max_total_risk_pct', '5 (1/symbol) / 2.0% hard cap (adaptive_scale_max_total_risk: false)', 'Captures multi-slot Sharpe scaling (~1.58× at ρ=0.25) while capping correlated BTC shocks.'],
            ['time_stop_enabled / anti_whipsaw_sl_only', '18 candles (< 0.4R MFE) / 1b delay on 1h & 5m after SL only', 'Recycles dead sideways slots faster for LLN throughput while blocking immediate SL revenge re-entries.'],
          ],
          note: 'Validate in Paper for 50–100 closed trades and inspect History → Analytics → RR Optimization & Risk Width Buckets (confirming 0.8%–2.5% stops outperform <0.6% stops and net PF ≥ 1.25) before stepping up to Testnet and Live.',
        },
      },
      {
        heading: '8.8 Operational Checklist for Applying LLN + Very Low Risk',
        steps: [
          'Verify gross expectancy is comfortably positive after realistic fees (target Paper Profit Factor ≥ 1.25–1.50 before scaling Live).',
          'Size trades in the 0.25%–0.50% risk band (or enable Fractional Kelly at 0.25×) so volatility drag ½·f²·σ_R² stays negligible relative to f·μ_R.',
          'Respect SL floors (sl_min_pct) on tight timeframes so taker fees and spread do not consume >10–15% of 1R per trade.',
          'Spread the low risk budget across multiple low-correlation setups (max_slots + Anti-Whipsaw) to harvest independent samples faster.',
          'Track realized R̄_N and Z_N across 200–300+ trades in History → Analytics rather than reacting to 10-trade variance clusters.',
        ],
      },
    ],
  },
  {
    id: 'bnf-guide',
    number: '09',
    title: 'BNF Mean-Reversion & MA Compression Playbook',
    summary: 'Complete 4-step panic-dip execution process, backward risk sizing, sector laggards, optional MA-compression squeeze presets, and fee-drag protection.',
    sections: [
      {
        heading: '9.1 The 4-Step BNF Execution Process',
        paragraphs: [
          'Inspired by Takashi Kotegawa (BNF), this short-term mean-reversion method relies purely on price action and distance from a moving average (25-day MA for JP/crypto, 20-day MA for US equities). Trades are typically held from one day to a week at most.',
          'Never buy solely because price hits an oversold threshold — wait for selling exhaustion confirmation, cap downside immediately below the signal candle’s lower wick, and detach once price snaps back toward the moving average.',
        ],
        steps: [
          'Filter for oversold candidates: look for a deviation rate of -20% or lower below the 25-day (or 20-day) MA, adjusting deeper in bear/panic markets (-30% to -35%) and for high-volatility names.',
          'Wait for selling exhaustion: require a sudden volume spike paired with either a long lower wick (buyers rejecting lower prices) or price stabilizing on rising volume. Prefer entering near the candle close so intraday flushes cannot erase the wick.',
          'Set strict stop-loss and size backward: place the stop just below the signal candle’s lower wick (sl_type: bnf_wick). Calculate position notional backward from your max dollar risk and stop distance.',
          'Take profits near the MA: use the 25-day / 20-day MA (deviation near 0%) as the primary exit (exit_signals: bnf_ma_exit). Hold briefly only if momentum surges cleanly; cut early if the bounce stalls.',
        ],
      },
      {
        heading: '9.2 Regime Thresholds & Optional Presets',
        paragraphs: [
          'All BNF and MA-Compression features are 100% optional and never alter your active default strategy unless you explicitly apply or import a preset from Cockpit → New/Edit Strategy → Presets → Others.',
        ],
        table: {
          columns: ['Preset ID', 'Signal / Exit', 'Timeframe', 'Best Use Case'],
          rows: [
            ['bnf-mean-rev-25', 'bnf_deviation / bnf_ma_exit (bnf_wick SL)', '1D', 'Balanced bull/normal panic dips (-20% from 25-MA).'],
            ['bnf-bear-panic-30', 'bnf_deviation / bnf_ma_exit (bnf_wick SL)', '1D', 'Deep bear-market capitulation (-30% to -35% flush).'],
            ['bnf-us-swing-20', 'bnf_deviation / bnf_ma_exit (bnf_wick SL)', '1D', 'US-style 20-MA swing mean-reversion setups.'],
            ['squeeze-btc-1d-sma', 'ma_compression (SMA) entry & trail exit', '1D', 'Multi-week base breakout when SMAs coil tightly.'],
            ['squeeze-mtf-5m-ema', 'ma_compression (4H) + ema_dual + rvol (5m)', '4H / 5m', 'MTF breakout trigger with HTF compression filter.'],
            ['squeeze-htf-1h-ema', 'ma_compression (EMA) + choppiness', '1H', 'Intraday trend launch filtering out choppy ranges.'],
          ],
        },
      },
      {
        heading: '9.3 Worked Example: Backward Sizing & Asymmetric Expectancy',
        example: {
          title: 'Sizing a Panic-Dip Entry Backward from the Lower Wick',
          meta: 'Account: $100,000 · Max Risk: 1% ($1,000) · Stop Distance: 8% below entry',
          columns: ['Metric', 'Calculation', 'Result'],
          rows: [
            ['Dollar Risk (1R)', '$100,000 × 1%', '$1,000'],
            ['Position Notional', '$1,000 ÷ 0.08', '$12,500'],
            ['Avg Loss (Stopped)', 'Exit immediately below wick low', '-$1,000 (-1.0R)'],
            ['Avg Win (MA Snapback)', 'Mean-reversion target near 0% dev', '+$1,600 (+1.6R)'],
            ['Expectancy @ 50% WR', '(0.5 × $1,600) − (0.5 × $1,000)', '+$300 / trade (+0.30R)'],
          ],
          note: 'Strings of small losses are normal when fading sharp drops. Profitability comes from keeping losers strictly capped at 1R while winners reach 1.5R+ toward the moving average.',
        },
      },
      {
        heading: '9.4 Sector Laggards, Fee Drag & Capital Guards',
        paragraphs: [
          'Sector Laggards tab: when a leader in a correlated sector (semis, banks, autos, crypto L1s) surges sharply, look for a lagging peer in the exact same group that has not rallied yet to capture sympathy catch-up moves.',
          'Avoiding death by chop and fee drag on tight timeframes (like 5m): micro-stops magnify round-trip taker fees and spread relative to 1R. Use the Guards button in the BNF Desk header to open Config → Risk → Capital Guards and configure max_fee_drag_pct, total_sl_guard_usdt, and sl_min_pct / sl_max_pct.',
          'For squeeze breakouts, combine a higher-timeframe ma_compression filter with lower-timeframe triggers rather than running raw 5m entries inside flat ranges.',
        ],
      },
      {
        heading: '9.5 Using the BNF Desk & Pine Screener',
        steps: [
          'Open BNF Desk (nav shortcut 5 or B) and use the collapsible Filters bar to set MA Period (25 JP / 20 US), Market Regime (Bull/Neutral/Bear/Panic), Timeframe, Deviation %, Min Volume Spike, and Min Lower Wick %.',
          'Review only symbols flagged Exhaustion Ready; treat Oversold · Wait as watchlist candidates only — avoid catching falling knives without absorption.',
          'Switch to Sector Laggards to inspect surging sectors and their lagging peers, and use Payoff & Sizing to model stop distance, position size, and expectancy before placing an order.',
          'Copy the generated script from the Pine Screener tab into TradingView on a 1D chart to screen external universes such as S&P 500 or Nasdaq 100.',
        ],
      },
    ],
  },
];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildGuideBookMarkdown() {
  const lines = [
    `# ${GUIDE_BOOK_META.title}`,
    '',
    `> ${GUIDE_BOOK_META.subtitle}`,
    '',
    '## Table of Contents',
    ...GUIDE_BOOK_CHAPTERS.map((ch) => `- [${ch.number}. ${ch.title}](#${ch.id})`),
    '',
  ];

  for (const ch of GUIDE_BOOK_CHAPTERS) {
    lines.push('---', '', `## ${ch.number}. ${ch.title} {#${ch.id}}`, '', ch.summary, '');
    for (const sec of ch.sections) {
      lines.push(`### ${sec.heading}`, '');
      if (Array.isArray(sec.paragraphs)) {
        for (const p of sec.paragraphs) {
          lines.push(p, '');
        }
      }
      if (Array.isArray(sec.steps)) {
        sec.steps.forEach((step, idx) => {
          lines.push(`${idx + 1}. ${step}`);
        });
        lines.push('');
      }
      if (sec.table) {
        lines.push(`| ${sec.table.columns.join(' | ')} |`);
        lines.push(`| ${sec.table.columns.map(() => '---').join(' | ')} |`);
        for (const row of sec.table.rows) {
          lines.push(`| ${row.join(' | ')} |`);
        }
        lines.push('');
      }
      if (sec.example) {
        lines.push(`**${sec.example.title}**`, '', `*${sec.example.meta}*`, '');
        lines.push(`| ${sec.example.columns.join(' | ')} |`);
        lines.push(`| ${sec.example.columns.map(() => '---').join(' | ')} |`);
        for (const row of sec.example.rows) {
          lines.push(`| ${row.join(' | ')} |`);
        }
        if (sec.example.note) {
          lines.push('', `> Note: ${sec.example.note}`);
        }
        lines.push('');
      }
    }
  }

  return lines.join('\n');
}

export function buildGuideBookHtml() {
  const tocItems = GUIDE_BOOK_CHAPTERS.map(
    (ch) => `<li><a href="#${escapeHtml(ch.id)}"><span class="toc-num">${escapeHtml(ch.number)}</span><span>${escapeHtml(ch.title)}</span></a></li>`
  ).join('\n');

  const chaptersHtml = GUIDE_BOOK_CHAPTERS.map((ch) => {
    const sectionsHtml = ch.sections
      .map((sec) => {
        const paragraphs = (sec.paragraphs || [])
          .map((p) => `<p>${escapeHtml(p)}</p>`)
          .join('\n');

        const steps = Array.isArray(sec.steps)
          ? `<ol class="steps">${sec.steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>`
          : '';

        const table = sec.table
          ? `<div class="table-wrap"><table><thead><tr>${sec.table.columns
              .map((c) => `<th>${escapeHtml(c)}</th>`)
              .join('')}</tr></thead><tbody>${sec.table.rows
              .map((r) => `<tr>${r.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
              .join('')}</tbody></table></div>`
          : '';

        const example = sec.example
          ? `<div class="example-box">
              <div class="example-title">${escapeHtml(sec.example.title)}</div>
              <div class="example-meta">${escapeHtml(sec.example.meta)}</div>
              <div class="table-wrap"><table><thead><tr>${sec.example.columns
                .map((c) => `<th>${escapeHtml(c)}</th>`)
                .join('')}</tr></thead><tbody>${sec.example.rows
                .map((r) => `<tr>${r.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`)
                .join('')}</tbody></table></div>
              ${sec.example.note ? `<p class="example-note"><strong>Note:</strong> ${escapeHtml(sec.example.note)}</p>` : ''}
            </div>`
          : '';

        return `<div class="section">
          <h3>${escapeHtml(sec.heading)}</h3>
          ${paragraphs}
          ${steps}
          ${table}
          ${example}
        </div>`;
      })
      .join('\n');

    return `<article id="${escapeHtml(ch.id)}" class="chapter">
      <div class="chapter-kicker">Chapter ${escapeHtml(ch.number)}</div>
      <h2>${escapeHtml(ch.title)}</h2>
      <p class="chapter-summary">${escapeHtml(ch.summary)}</p>
      ${sectionsHtml}
    </article>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(GUIDE_BOOK_META.title)}</title>
  <style>
    :root {
      --bg: #f8fafc;
      --surface: #ffffff;
      --ink: #0f172a;
      --muted: #475569;
      --border: #e2e8f0;
      --accent: #2563eb;
      --accent-soft: #eff6ff;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Plus Jakarta Sans", Helvetica, Arial, sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.6;
      -webkit-font-smoothing: antialiased;
    }
    .page {
      max-width: 900px;
      margin: 0 auto;
      padding: 40px 24px 72px;
    }
    header.cover {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 36px 32px;
      margin-bottom: 28px;
    }
    .cover-kicker {
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--accent);
      margin-bottom: 8px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 28px;
      line-height: 1.25;
      letter-spacing: -0.02em;
    }
    .subtitle {
      margin: 0 0 20px;
      color: var(--muted);
      font-size: 15px;
    }
    .print-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      padding-top: 16px;
      border-top: 1px solid var(--border);
      font-size: 13px;
      color: var(--muted);
    }
    .print-btn {
      background: var(--accent);
      color: #fff;
      border: 0;
      border-radius: 8px;
      padding: 8px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    nav.toc {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 20px 24px;
      margin-bottom: 32px;
    }
    nav.toc h2 {
      margin: 0 0 12px;
      font-size: 14px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
    }
    nav.toc ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 8px 18px;
    }
    nav.toc a {
      display: flex;
      align-items: baseline;
      gap: 10px;
      text-decoration: none;
      color: var(--ink);
      font-size: 14px;
      font-weight: 500;
      padding: 4px 0;
    }
    nav.toc a:hover { color: var(--accent); }
    .toc-num {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      color: var(--accent);
      font-weight: 700;
      font-size: 12px;
    }
    article.chapter {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 28px 32px;
      margin-bottom: 24px;
    }
    .chapter-kicker {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      font-weight: 700;
      color: var(--accent);
      text-transform: uppercase;
      letter-spacing: 0.08em;
    }
    article.chapter h2 {
      margin: 4px 0 8px;
      font-size: 22px;
      letter-spacing: -0.01em;
    }
    .chapter-summary {
      margin: 0 0 20px;
      color: var(--muted);
      font-size: 14.5px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
    }
    .section { margin-top: 22px; }
    .section h3 {
      margin: 0 0 10px;
      font-size: 16px;
      color: var(--ink);
    }
    .section p {
      margin: 0 0 12px;
      font-size: 14.5px;
      color: #1e293b;
    }
    ol.steps {
      margin: 0 0 14px;
      padding-left: 20px;
      font-size: 14px;
      color: #1e293b;
    }
    ol.steps li { margin-bottom: 6px; }
    .example-box {
      background: #f8fafc;
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
      margin: 14px 0;
    }
    .example-title {
      font-weight: 700;
      font-size: 14px;
      color: var(--ink);
    }
    .example-meta {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-variant-numeric: tabular-nums;
      font-size: 12px;
      color: var(--muted);
      margin: 3px 0 12px;
    }
    .example-note {
      margin: 10px 0 0 !important;
      font-size: 13px !important;
      color: var(--muted) !important;
    }
    .table-wrap { overflow-x: auto; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 13px;
      font-variant-numeric: tabular-nums;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
    }
    th, td {
      text-align: left;
      padding: 9px 12px;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }
    th {
      background: #f1f5f9;
      font-weight: 700;
      font-size: 12px;
      color: #334155;
    }
    tr:last-child td { border-bottom: 0; }
    footer {
      text-align: center;
      font-size: 12px;
      color: var(--muted);
      margin-top: 28px;
    }
    @media print {
      body { background: #fff; }
      .page { padding: 0; max-width: 100%; }
      .print-bar { display: none; }
      article.chapter { break-inside: avoid; page-break-inside: avoid; border: 1px solid #cbd5e1; }
    }
  </style>
</head>
<body>
  <main class="page">
    <header class="cover">
      <div class="cover-kicker">Momentum Trading Terminal · Offline Reference</div>
      <h1>${escapeHtml(GUIDE_BOOK_META.title)}</h1>
      <p class="subtitle">${escapeHtml(GUIDE_BOOK_META.subtitle)}</p>
      <div class="print-bar">
        <button class="print-btn" onclick="window.print()">Print / Save as PDF</button>
        <span>Self-contained offline guide — open anytime in any browser or save as PDF.</span>
      </div>
    </header>

    <nav class="toc" aria-label="Table of Contents">
      <h2>Table of Contents</h2>
      <ul>
        ${tocItems}
      </ul>
    </nav>

    ${chaptersHtml}

    <footer>
      Momentum Trading Terminal Guide Book · Educational &amp; Operational Reference · Historical models do not guarantee future performance.
    </footer>
  </main>
</body>
</html>`;
}

export function triggerGuideBookDownload(format = 'html') {
  if (typeof document === 'undefined' || typeof Blob === 'undefined') return false;
  const isMd = format === 'md' || format === 'markdown';
  const content = isMd ? buildGuideBookMarkdown() : buildGuideBookHtml();
  const mime = isMd ? 'text/markdown;charset=utf-8' : 'text/html;charset=utf-8';
  const ext = isMd ? 'md' : 'html';
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${GUIDE_BOOK_META.fileBaseName}.${ext}`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return true;
}
