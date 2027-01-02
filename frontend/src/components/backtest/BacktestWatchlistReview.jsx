import React, { useMemo, useState } from 'react';
import { fmtUSD } from '../../lib/theme';
import { buildStaticWatchlistPatch, rankBacktestWatchlist, staticWatchlistChanges } from '../../utils/backtestWatchlist.js';

export function BacktestWatchlistReview({ results, target, sourceLabel, engineMode, onApply, onCancel, busy, blockedReason }) {
  const candidates = useMemo(() => rankBacktestWatchlist(results), [results]);
  const strict = candidates.filter(c => c.robust);
  const basic = candidates.filter(c => c.recommended);
  const excluded = new Set([...(target.config?.excluded_symbols || []), ...(target.baseExclusions || [])].map(s => String(s).trim().toUpperCase()));
  const [selected, setSelected] = useState(() => strict.filter(c => !excluded.has(c.symbol)).map(c => c.symbol));
  const [error, setError] = useState('');
  const choose = (list) => setSelected(list.filter(c => !excluded.has(c.symbol)).map(c => c.symbol));
  let patch, invalid;
  try { patch = buildStaticWatchlistPatch(target.config, selected, target.baseExclusions); }
  catch (e) { invalid = e.message; }
  const changes = patch ? staticWatchlistChanges(target.config, patch) : null;
  return (
    <section data-testid="bt-watchlist-review" aria-label="Review static watchlist replacement" className="border border-accent/45 bg-background/50 rounded-xl p-3 flex flex-col gap-3 min-w-0">
      <div className="flex flex-wrap justify-between items-start gap-2">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-text">Replace with static watchlist</h4>
          <p className="text-xs text-dim break-words">From {sourceLabel} → {target.label} {target.kind === 'preset' ? '(saved only)' : `· ${engineMode} session`}</p>
        </div>
        <button type="button" disabled={busy} onClick={onCancel} className="text-xs text-dim min-h-[36px] px-2">Cancel</button>
      </div>
      <p className="text-xs text-dim">Stricter screen: ≥10 completed trades, PF ≥1.5, maximum 5 consecutive losses, and positive profit after removing the three best trades. This is in-sample screening, not out-of-sample validation. Review in paper mode first.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} onClick={() => choose(strict)} className="border border-accent/50 rounded-lg min-h-[36px] px-3 text-xs text-accent">Stricter picks ({strict.length})</button>
        <button type="button" disabled={busy} onClick={() => choose(basic)} className="border border-border rounded-lg min-h-[36px] px-3 text-xs text-text">Top picks ({basic.length})</button>
        <button type="button" disabled={busy} onClick={() => setSelected([])} className="border border-border rounded-lg min-h-[36px] px-3 text-xs text-dim">Clear</button>
      </div>
      {!strict.length && <p className="text-xs text-amber">No pairs pass the stricter screen. Nothing is preselected.</p>}
      <div className="max-h-72 overflow-y-auto divide-y divide-border/40">
        {candidates.filter(c => c.robust || c.recommended).map(c => (
          <label key={c.symbol} className="flex items-start gap-2 py-2 text-xs cursor-pointer min-w-0">
            <input type="checkbox" aria-label={`Select ${c.symbol}`} checked={selected.includes(c.symbol)} disabled={busy || excluded.has(c.symbol)}
              onChange={e => setSelected(old => e.target.checked ? [...old, c.symbol] : old.filter(s => s !== c.symbol))} />
            <span className="flex-1 min-w-0"><strong className="text-text">{c.symbol}</strong> <span className={c.robust ? 'text-green' : 'text-amber'}>{c.robust ? 'Stricter pick' : 'Top pick'}</span>
              <span className="block text-dim break-words">{excluded.has(c.symbol) ? 'Excluded by existing settings' : c.complete ? `${c.closedTrades} closed · PF ${Number.isFinite(c.profitFactor) ? c.profitFactor.toFixed(2) : '∞'} · streak ${c.lossStreak} · ex-top 3 ${fmtUSD(c.exTop3)} · realized DD ${fmtUSD(c.realizedDrawdown)}` : 'Incomplete trade ledger; robustness unknown'}</span>
            </span>
            <span className="text-text font-mono shrink-0">{fmtUSD(c.closedPnl ?? c.totalPnl)}</span>
          </label>
        ))}
      </div>
      {changes && <div className="text-xs text-dim space-y-1 break-words">
        <p><strong className="text-text">{patch.symbols.length} static pairs selected</strong> · {changes.added.length} added · {changes.removed.length} removed</p>
        <p>New list: {patch.symbols.join(', ')}</p>
        {changes.removed.length > 0 && <p>Remove from entry scope: {changes.removed.join(', ')}</p>}
        {changes.activeSoloCount > 0 && <p>{changes.activeSoloCount} enabled solo overrides will be disabled, not deleted.</p>}
        <p>Global discovery and rotation will be off; watchlist locked. Open positions keep their existing exit management.</p>
      </div>}
      {(blockedReason || invalid || error) && <p role="status" className="text-xs text-amber">{blockedReason || invalid || error}</p>}
      <button type="button" data-testid="bt-confirm-watchlist-replace" disabled={busy || !patch || Boolean(blockedReason)}
        onClick={async () => { setError(''); try { await onApply(patch); } catch (e) { setError(e.message || 'Replacement failed.'); } }}
        className="min-h-[44px] px-3 rounded-lg bg-accent text-background text-sm font-semibold disabled:opacity-40">
        {busy ? 'Saving…' : `Replace with ${selected.length} static pairs`}
      </button>
    </section>
  );
}
