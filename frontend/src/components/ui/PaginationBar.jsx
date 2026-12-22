import React from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { cn } from './utils';
import { paginateItems } from '../../utils/pagination.js';

export { paginateItems };

/**
 * Compact, mobile-first pagination bar shared across Trade History lists.
 * Respects data-micro view density modes and stays minimal in 90%/95% views.
 */
export const PaginationBar = ({
  page = 1,
  pageSize = 20,
  totalItems = 0,
  onPageChange,
  compact = false,
  className = '',
  testIdPrefix = 'trade-pagination',
}) => {
  const size = Math.max(1, Number(pageSize) || 20);
  const totalPages = Math.max(1, Math.ceil(totalItems / size));
  if (totalPages <= 1) return null;

  const safePage = Math.min(Math.max(1, Math.floor(Number(page) || 1)), totalPages);
  const startItem = (safePage - 1) * size + 1;
  const endItem = Math.min(totalItems, safePage * size);
  const hasPrev = safePage > 1;
  const hasNext = safePage < totalPages;

  const goTo = (nextPage) => {
    if (typeof onPageChange !== 'function') return;
    const clamped = Math.min(Math.max(1, nextPage), totalPages);
    if (clamped !== safePage) onPageChange(clamped);
  };

  const btnBase =
    'inline-flex items-center justify-center rounded-lg border text-xs font-semibold transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none select-none';
  const btnEnabled =
    'border-border/70 bg-surface/70 text-text hover:bg-surface hover:border-accent/40 cursor-pointer';
  const btnDisabled =
    'border-border/35 bg-surface/25 text-dim/40 cursor-not-allowed';

  return (
    <nav
      aria-label="Trade history pagination"
      data-testid={testIdPrefix}
      className={cn(
        'flex items-center gap-2 pt-3',
        compact ? 'justify-center' : 'justify-between flex-wrap',
        className
      )}
    >
      {!compact && (
        <span
          data-micro="50"
          data-testid={`${testIdPrefix}-range`}
          className="text-[11px] font-mono tabular-nums text-dim"
        >
          {startItem}–{endItem} of {totalItems}
        </span>
      )}

      <div className={cn('inline-flex items-center gap-1.5', !compact && 'ml-auto')}>
        {!compact && totalPages > 2 && (
          <button
            type="button"
            disabled={!hasPrev}
            onClick={() => goTo(1)}
            aria-label="First page"
            data-micro="50"
            data-testid={`${testIdPrefix}-first`}
            className={cn(btnBase, 'h-8 w-8', hasPrev ? btnEnabled : btnDisabled)}
          >
            <ChevronsLeft size={14} aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          disabled={!hasPrev}
          onClick={() => goTo(safePage - 1)}
          aria-label="Previous page"
          data-testid={`${testIdPrefix}-prev`}
          className={cn(
            btnBase,
            compact ? 'h-8 px-2.5 gap-1' : 'h-8 px-2.5 sm:px-3 gap-1',
            hasPrev ? btnEnabled : btnDisabled
          )}
        >
          <ChevronLeft size={14} aria-hidden="true" />
          {!compact && <span data-micro="50" className="hidden xs:inline">Prev</span>}
        </button>

        <span
          aria-current="page"
          data-testid={`${testIdPrefix}-indicator`}
          className="px-2 text-xs font-mono font-semibold tabular-nums text-text min-w-[54px] text-center"
        >
          {safePage} / {totalPages}
        </span>

        <button
          type="button"
          disabled={!hasNext}
          onClick={() => goTo(safePage + 1)}
          aria-label="Next page"
          data-testid={`${testIdPrefix}-next`}
          className={cn(
            btnBase,
            compact ? 'h-8 px-2.5 gap-1' : 'h-8 px-2.5 sm:px-3 gap-1',
            hasNext ? btnEnabled : btnDisabled
          )}
        >
          {!compact && <span data-micro="50" className="hidden xs:inline">Next</span>}
          <ChevronRight size={14} aria-hidden="true" />
        </button>

        {!compact && totalPages > 2 && (
          <button
            type="button"
            disabled={!hasNext}
            onClick={() => goTo(totalPages)}
            aria-label="Last page"
            data-micro="50"
            data-testid={`${testIdPrefix}-last`}
            className={cn(btnBase, 'h-8 w-8', hasNext ? btnEnabled : btnDisabled)}
          >
            <ChevronsRight size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </nav>
  );
};

export default PaginationBar;
