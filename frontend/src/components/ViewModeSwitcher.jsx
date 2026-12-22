import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { shallow } from 'zustand/shallow';
import { Check, ChevronDown, Eye, Layers, SlidersHorizontal, Sparkles } from 'lucide-react';
import { useTradingStore } from '../store/trading';
import { VIEW_MODES, getViewModeMeta } from '../utils/viewMode.js';
import { cn } from './ui/utils';
import { MotionSegmentedPill } from './ui/SmoothMotion';

const getModeIcon = (modeId) => {
  if (modeId === 'minimal') return Eye;
  if (modeId === 'clean' || modeId === 'focused') return Sparkles;
  if (modeId === 'balanced' || modeId === 'streamlined') return SlidersHorizontal;
  return Layers;
};

/**
 * Global persistent View Mode switcher supporting all 6 progressive levels
 * (95%, 90%, 70%, 50%, 25% less info, and Full).
 *
 * Intentionally avoids Radix <Tooltip> wrappers so tapGuard scroll suppression
 * can never swallow clicks/taps on mode toggles.
 *
 * Variants:
 * - "popover": Compact trigger + portaled 6-mode menu (headers, modals — never clipped by overflow-hidden)
 * - "segmented": Compact 2x3 grid of all 6 levels (expanded sidebar footer)
 * - "cycle": Single compact button cycling through modes (collapsed sidebar icon bar)
 */
export const ViewModeSwitcher = React.memo(({
  variant = 'popover',
  size = 'sm',
  layoutId = 'global-view-mode-pill',
  className = '',
  showLabelsOnMobile = true,
}) => {
  const { viewMode, setViewMode, cycleViewMode } = useTradingStore(
    (state) => ({
      viewMode: state.viewMode || 'full',
      setViewMode: state.setViewMode,
      cycleViewMode: state.cycleViewMode,
    }),
    shallow
  );

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  const currentMeta = getViewModeMeta(viewMode);
  const CurrentIcon = getModeIcon(currentMeta.id);

  useEffect(() => {
    if (!menuOpen || variant !== 'popover') return undefined;

    const updatePosition = () => {
      const btn = triggerRef.current;
      if (!btn || typeof window === 'undefined') return;
      const rect = btn.getBoundingClientRect();
      const menuWidth = Math.min(288, window.innerWidth - 16);
      const preferredLeft = rect.right - menuWidth;
      const left = Math.max(8, Math.min(preferredLeft, window.innerWidth - menuWidth - 8));
      const estimatedHeight = 310;
      const spaceBelow = window.innerHeight - rect.bottom;
      const top =
        spaceBelow < estimatedHeight && rect.top > estimatedHeight
          ? Math.max(8, rect.top - estimatedHeight - 6)
          : Math.min(window.innerHeight - 80, rect.bottom + 6);
      setMenuPos({ top, left, width: menuWidth });
    };

    updatePosition();

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };

    const onPointerDown = (e) => {
      const target = e.target;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setMenuOpen(false);
    };

    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [menuOpen, variant]);

  if (variant === 'cycle') {
    return (
      <button
        type="button"
        onClick={cycleViewMode}
        title={`View: ${currentMeta.label} (${currentMeta.name}) — Click or press [V] to switch`}
        data-testid="view-mode-cycle-btn"
        aria-label={`View mode: ${currentMeta.label}. Activate to cycle view mode.`}
        className={cn(
          'inline-flex items-center justify-center gap-1 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
          size === 'md' ? 'h-9 px-3 text-xs font-semibold' : 'h-8 px-2 text-[11px] font-semibold',
          currentMeta.id === 'full'
            ? 'bg-surface border-border/70 text-dim hover:text-text hover:border-accent/40'
            : 'bg-accent/10 border-accent/35 text-accent hover:bg-accent/15',
          className
        )}
      >
        <CurrentIcon size={13} className="shrink-0" aria-hidden="true" />
        <span className={cn('font-mono tabular-nums', !showLabelsOnMobile && 'hidden sm:inline')}>
          {currentMeta.shortLabel}
        </span>
      </button>
    );
  }

  if (variant === 'segmented') {
    return (
      <div
        role="radiogroup"
        aria-label="App view mode"
        data-testid="view-mode-switcher"
        className={cn(
          'grid grid-cols-3 gap-0.5 rounded-lg border border-border/70 bg-surface p-0.5 select-none shrink-0',
          className
        )}
      >
        {VIEW_MODES.map((mode) => {
          const active = currentMeta.id === mode.id;
          return (
            <button
              key={mode.id}
              type="button"
              role="radio"
              aria-checked={active}
              title={`${mode.label} (${mode.name}): ${mode.description} [V]`}
              data-testid={`view-mode-option-${mode.id}`}
              onClick={() => setViewMode(mode.id)}
              className={cn(
                'relative overflow-hidden inline-flex items-center justify-center rounded-md font-semibold font-mono tabular-nums transition-colors duration-200 ease-[var(--ease-out-expo)] cursor-pointer whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                size === 'md'
                  ? 'min-h-[32px] px-2 text-xs'
                  : 'min-h-[26px] px-1.5 text-[11px]',
                active ? 'text-on-accent' : 'text-dim hover:text-text'
              )}
            >
              {active && (
                <MotionSegmentedPill
                  layoutId={layoutId}
                  className="rounded-md bg-accent shadow-xs z-0"
                />
              )}
              <span className="relative z-10">{mode.shortLabel}</span>
            </button>
          );
        })}
      </div>
    );
  }

  // Default: variant === 'popover'
  const isUltraClean = currentMeta.reductionPct >= 90;
  const menuPortal =
    menuOpen && menuPos && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="Select app view mode"
            data-testid="view-mode-menu"
            style={{
              position: 'fixed',
              top: `${menuPos.top}px`,
              left: `${menuPos.left}px`,
              width: `${isUltraClean ? Math.min(208, menuPos.width) : menuPos.width}px`,
            }}
            className="z-[120] rounded-xl border border-border bg-surface shadow-2xl shadow-black/50 p-1.5"
          >
            {!isUltraClean && (
              <div className="px-2.5 py-1 flex items-center justify-between border-b border-border/40 mb-1">
                <span className="text-[11px] font-semibold text-text">View</span>
                <span className="text-[10px] font-mono text-dim" data-micro="25">[V]</span>
              </div>
            )}
            <div className="flex flex-col gap-0.5">
              {VIEW_MODES.map((mode) => {
                const active = currentMeta.id === mode.id;
                return (
                  <button
                    key={mode.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    data-testid={`view-mode-option-${mode.id}`}
                    onClick={() => {
                      setViewMode(mode.id);
                      setMenuOpen(false);
                    }}
                    className={cn(
                      'w-full px-2.5 rounded-lg text-left flex items-center justify-between gap-2.5 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                      isUltraClean ? 'py-1.5' : 'py-2 items-start',
                      active
                        ? 'bg-accent/12 text-text'
                        : 'hover:bg-surface-elevated/70 text-text'
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className={cn(
                          'text-xs font-semibold font-mono tabular-nums',
                          active ? 'text-accent' : 'text-text'
                        )}>
                          {isUltraClean ? mode.shortLabel : mode.label}
                        </span>
                        {mode.id !== 'full' && (
                          <>
                            <span aria-hidden="true" className="text-border">·</span>
                            <span className="text-[11px] text-dim font-medium">{mode.name}</span>
                          </>
                        )}
                      </div>
                      {!isUltraClean && (
                        <p className="text-[11px] text-dim leading-snug mt-0.5">
                          {mode.description}
                        </p>
                      )}
                    </div>
                    {active && (
                      <Check size={14} className="text-accent shrink-0" aria-hidden="true" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setMenuOpen((prev) => !prev)}
        title={`View: ${currentMeta.label} (${currentMeta.name}) — Click to choose or press [V] to cycle`}
        data-testid="view-mode-popover-trigger"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={`View mode: ${currentMeta.label}. Open view density menu.`}
        className={cn(
          'inline-flex items-center justify-center gap-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
          size === 'md' ? 'h-9 px-3 text-xs font-semibold' : 'h-8 px-2.5 text-[11px] font-semibold',
          currentMeta.id === 'full'
            ? 'bg-surface border-border/70 text-dim hover:text-text hover:border-accent/40'
            : 'bg-accent/10 border-accent/35 text-accent hover:bg-accent/15',
          className
        )}
      >
        {!isUltraClean && <CurrentIcon size={13} className="shrink-0" aria-hidden="true" />}
        <span className={cn('font-mono tabular-nums', !showLabelsOnMobile && 'hidden sm:inline')}>
          <span className="sm:hidden">{currentMeta.shortLabel}</span>
          <span className="hidden sm:inline">{isUltraClean ? currentMeta.shortLabel : currentMeta.label}</span>
        </span>
        <ChevronDown
          size={12}
          aria-hidden="true"
          className={cn('shrink-0 opacity-75 transition-transform duration-150', menuOpen && 'rotate-180')}
        />
      </button>
      {menuPortal}
    </>
  );
});

ViewModeSwitcher.displayName = 'ViewModeSwitcher';
