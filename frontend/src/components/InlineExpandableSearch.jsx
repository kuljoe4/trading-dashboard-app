import React, { useEffect, useRef } from 'react';
import { Search, X } from 'lucide-react';
import { cn } from './ui/primitives';

const SIZE_CLASSES = {
  sm: {
    bar: 'min-h-[36px] sm:min-h-[32px]',
    input: 'h-[36px] sm:h-8',
    doneBtn: 'h-[36px] sm:h-8 px-2.5',
    triggerIdle: 'w-[36px] h-[36px] sm:w-8 sm:h-8',
    triggerActive: 'h-[36px] sm:h-8 px-2.5 max-w-[130px] sm:max-w-[160px]',
    clearActive: 'w-[30px] h-[36px] sm:w-7 sm:h-8',
    iconSize: 13,
  },
  md: {
    bar: 'min-h-[40px] sm:min-h-[36px]',
    input: 'h-[40px] sm:h-9',
    doneBtn: 'h-[40px] sm:h-9 px-3',
    triggerIdle: 'w-[40px] h-[40px] sm:w-9 sm:h-9',
    triggerActive: 'h-[40px] sm:h-9 px-2.5 max-w-[130px] sm:max-w-[170px]',
    clearActive: 'w-[34px] h-[40px] sm:w-8 sm:h-9',
    iconSize: 14,
  },
};

/**
 * Standard Expandable Inline Search Bar (expanded state).
 * Replaces its parent toolbar row in-place with zero layout shift,
 * auto-focuses on mount, supports Escape (clear + close), Enter (submit or close),
 * empty-blur auto-dismiss, inline clear preserving focus, and Done/Cancel button.
 */
export function InlineSearchBar({
  value,
  onChange,
  onClose,
  onSubmit,
  onFocus,
  inputRef: externalRef,
  placeholder = 'Search...',
  ariaLabel = 'Search',
  clearAriaLabel = 'Clear search',
  size = 'sm',
  testId,
  doneTestId,
  trailingSlot = null,
  transformValue,
  className = '',
  inputClassName = '',
}) {
  const internalRef = useRef(null);
  const resolvedRef = externalRef || internalRef;
  const barRef = useRef(null);
  const blurCloseTimerRef = useRef(null);
  const suppressBlurCloseRef = useRef(false);
  const s = SIZE_CLASSES[size] || SIZE_CLASSES.sm;

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      resolvedRef.current?.focus();
    });
    return () => {
      cancelAnimationFrame(id);
      if (blurCloseTimerRef.current) {
        clearTimeout(blurCloseTimerRef.current);
        blurCloseTimerRef.current = null;
      }
    };
  }, [resolvedRef]);

  const trimmed = (value || '').trim();

  const armSuppressBlurClose = () => {
    suppressBlurCloseRef.current = true;
    if (typeof window !== 'undefined') {
      const release = () => {
        setTimeout(() => {
          suppressBlurCloseRef.current = false;
        }, 0);
      };
      window.addEventListener('pointerup', release, { once: true });
      window.addEventListener('pointercancel', release, { once: true });
    }
  };

  const handleCloseClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (blurCloseTimerRef.current) {
      clearTimeout(blurCloseTimerRef.current);
      blurCloseTimerRef.current = null;
    }
    suppressBlurCloseRef.current = false;
    onClose();
  };

  return (
    <div
      ref={barRef}
      data-testid={testId}
      className={cn('flex items-center gap-1.5 w-full min-w-0', s.bar, className)}
    >
      <div className="relative flex-1 min-w-0">
        <Search
          size={s.iconSize}
          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-accent pointer-events-none"
        />
        <input
          ref={resolvedRef}
          type="text"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={placeholder}
          aria-label={ariaLabel}
          value={value}
          onFocus={(e) => {
            suppressBlurCloseRef.current = false;
            if (blurCloseTimerRef.current) {
              clearTimeout(blurCloseTimerRef.current);
              blurCloseTimerRef.current = null;
            }
            onFocus?.(e);
          }}
          onChange={(e) => {
            const next = transformValue ? transformValue(e.target.value) : e.target.value;
            onChange(next);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onChange('');
              onClose();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (onSubmit) {
                onSubmit();
              } else {
                onClose();
              }
            }
          }}
          onBlur={(e) => {
            if (suppressBlurCloseRef.current) return;
            if (trimmed === '' && !barRef.current?.contains(e.relatedTarget)) {
              if (blurCloseTimerRef.current) clearTimeout(blurCloseTimerRef.current);
              // Defer empty-blur auto-dismiss past the active pointerup/click cycle so
              // tapping Cancel/Done on Safari/iOS (where button clicks yield null relatedTarget)
              // never swaps the collapsed toolbar buttons underneath the user's tap.
              blurCloseTimerRef.current = setTimeout(() => {
                blurCloseTimerRef.current = null;
                if (suppressBlurCloseRef.current) return;
                if (barRef.current?.contains(document.activeElement)) return;
                onClose();
              }, 150);
            }
          }}
          className={cn(
            'w-full bg-background/85 border border-accent/60 rounded-xl pl-8 py-1 text-xs font-medium text-text placeholder:text-dim/60 focus:border-accent focus:bg-background focus:outline-none',
            trailingSlot ? 'pr-24' : 'pr-8',
            s.input,
            inputClassName
          )}
        />
        <div className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
          {trailingSlot}
          {value && (
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                armSuppressBlurClose();
              }}
              onPointerDown={armSuppressBlurClose}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (blurCloseTimerRef.current) {
                  clearTimeout(blurCloseTimerRef.current);
                  blurCloseTimerRef.current = null;
                }
                suppressBlurCloseRef.current = false;
                onChange('');
                resolvedRef.current?.focus();
              }}
              aria-label={clearAriaLabel}
              className="min-w-[28px] min-h-[28px] flex items-center justify-center text-dim hover:text-text rounded-lg cursor-pointer"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>
      <button
        type="button"
        data-testid={doneTestId}
        onMouseDown={(e) => {
          e.preventDefault();
          armSuppressBlurClose();
        }}
        onPointerDown={armSuppressBlurClose}
        onClick={handleCloseClick}
        className={cn(
          'rounded-xl text-xs font-semibold text-accent hover:bg-accent/10 shrink-0 cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
          s.doneBtn
        )}
      >
        {trimmed ? 'Done' : 'Cancel'}
      </button>
    </div>
  );
}

/**
 * Standard Expandable Inline Search Trigger (collapsed state).
 * Renders a compact square search icon inline with sibling toolbar actions.
 * When a query is active, shows an active filter chip + one-tap clear button.
 */
export function InlineSearchTrigger({
  value,
  onOpen,
  onClear,
  ariaLabel = 'Search',
  activeAriaLabel,
  clearAriaLabel = 'Clear active search',
  title = 'Search',
  size = 'sm',
  testId,
  className = '',
  shortcutHint = false,
}) {
  const s = SIZE_CLASSES[size] || SIZE_CLASSES.sm;
  const trimmed = (value || '').trim();

  return (
    <div className={cn('flex items-center gap-1 shrink-0', className)}>
      <button
        type="button"
        data-testid={testId}
        data-search-trigger="true"
        aria-label={trimmed ? (activeAriaLabel || `Edit search: ${trimmed}`) : ariaLabel}
        aria-expanded={false}
        onClick={onOpen}
        title={shortcutHint ? `${title} (/)` : title}
        className={cn(
          'rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer shrink-0 whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none transition-colors',
          trimmed
            ? cn(s.triggerActive, 'bg-accent/12 border-accent/45 text-accent')
            : cn(s.triggerIdle, 'bg-background/60 border-border/70 text-dim hover:text-text hover:border-accent/40 hover:bg-background/80')
        )}
      >
        <Search size={s.iconSize} className="shrink-0" />
        {trimmed && (
          <span className="truncate text-[11px]">{trimmed}</span>
        )}
      </button>
      {trimmed && onClear && (
        <button
          type="button"
          onClick={onClear}
          aria-label={clearAriaLabel}
          title="Clear search"
          className={cn(
            'rounded-xl border border-border/60 bg-background/60 text-dim hover:text-text hover:bg-background/80 flex items-center justify-center cursor-pointer shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none transition-colors',
            s.clearActive
          )}
        >
          <X size={12} />
        </button>
      )}
    </div>
  );
}
