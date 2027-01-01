import React, { useMemo, useState, useRef, useEffect } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Search, X, Check, Clock, ChevronDown } from 'lucide-react';
import { cn } from '../ui/utils';
import { shouldIgnoreTapClick } from '../../utils/tapGuard.js';

export function getTimelineDotClass(kind) {
  switch (kind) {
    case 'added':
      return 'bg-accent ring-accent/25';
    case 'active':
      return 'bg-green ring-green/25';
    case 'tested':
    case 'used':
      return 'bg-amber ring-amber/25';
    default:
      return 'bg-dim/55 ring-border/50';
  }
}

export function getTimelineTextClass(kind) {
  switch (kind) {
    case 'added':
      return 'text-accent';
    case 'active':
      return 'text-green';
    case 'tested':
    case 'used':
      return 'text-amber';
    default:
      return 'text-dim';
  }
}

export function groupPresetOptions(options = []) {
  const map = new Map();
  const order = [];
  for (const opt of options) {
    const key = opt.group || 'Presets';
    if (!map.has(key)) {
      map.set(key, []);
      order.push(key);
    }
    map.get(key).push(opt);
  }
  return order.map((groupLabel) => ({
    groupLabel,
    items: map.get(groupLabel),
  }));
}

/**
 * Mobile-first bottom-sheet preset selector displaying presets on a vertical
 * recency timeline so timestamps ("Added", "Tested", "Updated") are never clipped.
 */
export function BacktestMobilePresetSheet({
  options = [],
  counts = { all: 0, added: 0, recent: 0, active: 0 },
  filter = 'all',
  onFilterChange,
  groupBy = 'recency',
  onGroupByChange,
  value = '',
  onSelect,
  emptyMessage = 'No presets available',
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef(null);

  useEffect(() => {
    if (!open && query) {
      setQuery('');
    }
  }, [open, query]);

  const selectedOption = useMemo(
    () => options.find((o) => o.value === value) || null,
    [options, value],
  );

  const visibleGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
    const filtered = tokens.length === 0
      ? options
      : options.filter((opt) => {
          const hay = `${opt.label || ''} ${opt.meta || ''} ${opt.recencyNote || ''} ${opt.keywords || ''} ${opt.group || ''}`.toLowerCase();
          return tokens.every((tok) => hay.includes(tok));
        });
    return groupPresetOptions(filtered);
  }, [options, query]);

  const visibleCount = useMemo(
    () => visibleGroups.reduce((sum, g) => sum + g.items.length, 0),
    [visibleGroups],
  );

  const handlePick = (presetValue) => {
    onSelect?.(presetValue);
    setOpen(false);
  };

  return (
    <div className="sm:hidden">
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Trigger asChild>
          <button
            type="button"
            data-testid="bt-preset-mobile-trigger"
            aria-label="Choose saved preset"
            onClick={(e) => {
              if (shouldIgnoreTapClick(e)) {
                e.preventDefault();
              }
            }}
            className={cn(
              'w-full min-h-[52px] px-3 py-2 rounded-xl border border-border/85 bg-surface/95',
              'flex items-center justify-between gap-2.5 text-left transition-colors',
              'active:bg-surface-elevated/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/35 cursor-pointer',
            )}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 min-w-0">
                {selectedOption && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'w-2 h-2 rounded-full ring-2 shrink-0',
                      getTimelineDotClass(selectedOption.timelineKind),
                    )}
                  />
                )}
                <span className={cn('text-xs font-semibold truncate strategy-name', selectedOption ? 'text-text' : 'text-dim')}>
                  {selectedOption ? selectedOption.label : 'Select a saved preset…'}
                </span>
              </div>
              {selectedOption && (
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4">
                  {selectedOption.meta && (
                    <span className="text-[10.5px] font-mono text-dim">
                      {selectedOption.meta}
                    </span>
                  )}
                  {selectedOption.recencyNote && (
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 text-[10.5px] font-mono tabular-nums font-medium',
                        getTimelineTextClass(selectedOption.timelineKind),
                      )}
                    >
                      <Clock size={10} className="shrink-0" />
                      <span>{selectedOption.recencyNote}</span>
                    </span>
                  )}
                </div>
              )}
            </div>
            <ChevronDown size={15} className="text-dim shrink-0" />
          </button>
        </Dialog.Trigger>

        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[150] bg-black/65 backdrop-blur-[2px]" />
          <Dialog.Content
            data-testid="bt-preset-timeline-sheet"
            className={cn(
              'fixed inset-x-0 bottom-0 z-[160] flex flex-col max-h-[86dvh]',
              'rounded-t-2xl border-t border-x border-border bg-surface text-text',
              'shadow-[0_-18px_42px_-12px_rgba(0,0,0,0.65)] focus:outline-none',
            )}
          >
            {/* Drag handle */}
            <div className="flex justify-center pt-2 pb-1 shrink-0" aria-hidden="true">
              <div className="w-9 h-1 rounded-full bg-border-hover/80" />
            </div>

            {/* Header */}
            <div className="px-4 pb-2.5 flex items-start justify-between gap-3 border-b border-border/60 shrink-0">
              <div className="min-w-0">
                <Dialog.Title className="text-sm font-bold text-text leading-tight">
                  Presets Timeline
                </Dialog.Title>
                <Dialog.Description className="text-[11px] text-dim mt-0.5 leading-snug">
                  Tap a preset to load it for backtesting.
                </Dialog.Description>
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label="Close preset picker"
                  className="min-w-[34px] min-h-[34px] rounded-lg border border-border/70 bg-background/60 flex items-center justify-center text-dim hover:text-text cursor-pointer shrink-0"
                >
                  <X size={16} />
                </button>
              </Dialog.Close>
            </div>

            {/* Sticky Search + Filter + Group Controls */}
            <div className="px-3.5 py-2.5 space-y-2 border-b border-border/60 bg-surface shrink-0">
              <div className="relative flex items-center">
                <Search size={14} className="absolute left-3 text-dim pointer-events-none" />
                <input
                  ref={searchRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search name, TF, signal, or recency…"
                  aria-label="Search saved presets"
                  className="w-full h-9 pl-9 pr-8 rounded-xl bg-background/85 border border-border/75 text-xs text-text placeholder:text-dim/70 focus:outline-none focus:border-accent"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      searchRef.current?.focus();
                    }}
                    aria-label="Clear search"
                    className="absolute right-2 p-1 rounded text-dim hover:text-text cursor-pointer"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-4 gap-1 p-0.5 rounded-xl bg-background/65 border border-border/55">
                {[
                  { id: 'all', label: 'All', count: counts.all },
                  { id: 'added', label: 'Added', count: counts.added },
                  { id: 'recent', label: 'Recent', count: counts.recent },
                  { id: 'active', label: 'Active', count: counts.active },
                ].map((tab) => {
                  const isCurrent = filter === tab.id;
                  const isEmpty = tab.id !== 'all' && tab.count === 0;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      disabled={isEmpty}
                      onClick={() => onFilterChange?.(tab.id)}
                      className={cn(
                        'min-h-[34px] px-1 rounded-lg text-[11px] font-semibold transition-colors flex items-center justify-center gap-1 cursor-pointer',
                        isCurrent
                          ? 'bg-accent/15 text-accent border border-accent/30'
                          : 'text-dim border border-transparent hover:text-text',
                        isEmpty && 'opacity-40 cursor-not-allowed',
                      )}
                    >
                      <span>{tab.label}</span>
                      <span className="text-[10px] font-mono tabular-nums opacity-80">{tab.count}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-medium text-dim uppercase tracking-wider">
                  Sort / Group
                </span>
                <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-background/65 border border-border/55">
                  {[
                    { id: 'recency', label: 'Recency' },
                    { id: 'timeframe', label: 'TF' },
                    { id: 'mode', label: 'Mode' },
                  ].map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => onGroupByChange?.(g.id)}
                      className={cn(
                        'px-2.5 min-h-[28px] rounded-md text-[11px] font-semibold transition-colors cursor-pointer',
                        groupBy === g.id
                          ? 'bg-accent text-on-accent'
                          : 'text-dim hover:text-text',
                      )}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Scrollable Vertical Recency Timeline */}
            <div className="overflow-y-auto overscroll-contain px-3.5 py-3 flex-1 min-h-0 pb-[max(1rem,env(safe-area-inset-bottom))]">
              {visibleCount === 0 ? (
                <div className="py-8 px-4 text-center text-xs text-dim">
                  {query ? `No presets match "${query}"` : emptyMessage}
                </div>
              ) : (
                <div className="space-y-4">
                  {visibleGroups.map((group) => (
                    <section key={group.groupLabel} className="space-y-1.5">
                      <div className="flex items-center gap-2 px-1">
                        <Clock size={11} className="text-dim shrink-0" />
                        <h3 className="text-[10.5px] font-bold uppercase tracking-wider text-dim">
                          {group.groupLabel}
                        </h3>
                      </div>

                      <div className="relative pl-5 space-y-1.5">
                        {/* Vertical timeline rail */}
                        <span
                          aria-hidden="true"
                          className="absolute left-[7px] top-3 bottom-3 w-px bg-border/80"
                        />

                        {group.items.map((item) => {
                          const isSelected = item.value === value;
                          return (
                            <button
                              key={`${group.groupLabel}-${item.value}`}
                              type="button"
                              onClick={(e) => {
                                if (shouldIgnoreTapClick(e)) return;
                                handlePick(item.value);
                              }}
                              className={cn(
                                'relative w-full text-left rounded-xl px-3 py-2.5 border transition-colors cursor-pointer',
                                'flex items-start justify-between gap-2.5 min-h-[54px]',
                                isSelected
                                  ? 'bg-accent/12 border-accent/45 text-text'
                                  : 'bg-background/45 border-border/55 text-text active:bg-surface-elevated/75',
                              )}
                            >
                              {/* Timeline node dot */}
                              <span
                                aria-hidden="true"
                                className={cn(
                                  'absolute -left-[17px] top-4 w-2.5 h-2.5 rounded-full ring-2 ring-surface',
                                  getTimelineDotClass(item.timelineKind),
                                )}
                              />

                              <div className="min-w-0 flex-1">
                                <div className={cn('text-xs font-semibold leading-snug break-words', isSelected && 'text-accent')}>
                                  {item.label}
                                </div>
                                {item.recencyNote && (
                                  <div
                                    className={cn(
                                      'mt-1 inline-flex items-center gap-1 text-[10.5px] font-mono tabular-nums font-medium leading-tight',
                                      getTimelineTextClass(item.timelineKind),
                                    )}
                                  >
                                    <span>{item.recencyNote}</span>
                                  </div>
                                )}
                                {item.meta && (
                                  <div className="mt-0.5 text-[10.5px] font-mono text-dim leading-snug">
                                    {item.meta}
                                  </div>
                                )}
                              </div>

                              {isSelected && (
                                <Check size={15} strokeWidth={2.5} className="text-accent shrink-0 mt-0.5" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

export default BacktestMobilePresetSheet;
