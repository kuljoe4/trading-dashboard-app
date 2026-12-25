import React from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import { shallow } from 'zustand/shallow';
import { useTradingStore } from '../../store/trading';
import { VIEW_MODES } from '../../utils/viewMode.js';
import { THEMES } from '../../lib/theme.js';
import { cn } from '../ui/utils';
import { SimplePageHeader } from './SimplePageHeader';
import { EngineSwitch } from '../EngineSwitch';
import { PWAInstallButton } from '../PWAInstallButton';
import { useSelectedEngine } from '../../hooks/useSelectedEngine';
import { goBack } from '../../utils/navigation.js';

/**
 * Serene Settings view for 95% Minimal, 90% Clean, and 70% Focused modes.
 * Exposes all 6 persistent view density levels, Theme, Live/Paper switch,
 * quick preferences (in 70% Focused), and direct access to Full Settings.
 */
export const SimplifiedSettingsView = ({
  mode = 'minimal',
  keySummaryLabel = null,
}) => {
  const isMinimal = mode === 'minimal';
  const isFocused = mode === 'focused';
  const selectedEngine = useSelectedEngine();
  const {
    viewMode,
    setViewMode,
    theme: currentTheme,
    setTheme,
    sessionActive,
    initialStatusLoaded,
    isThrottled,
    setThrottled,
    healthEnabled,
    setHealthEnabled,
  } = useTradingStore(
    (state) => ({
      viewMode: state.viewMode || 'full',
      setViewMode: state.setViewMode,
      theme: state.theme || 'default',
      setTheme: state.setTheme,
      sessionActive: state.sessionActive,
      initialStatusLoaded: state.initialStatusLoaded,
      isThrottled: state.isThrottled,
      setThrottled: state.setThrottled,
      healthEnabled: state.healthEnabled,
      setHealthEnabled: state.setHealthEnabled,
    }),
    shallow
  );

  return (
    <div
      data-testid="simplified-settings-view"
      data-view-mode={mode}
      className={cn(
        'w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 pb-28 lg:pb-16',
        isMinimal ? 'max-w-[680px]' : isFocused ? 'max-w-[960px]' : 'max-w-[840px]'
      )}
    >
      <SimplePageHeader
        title="Settings"
        backAction={() => goBack('#/')}
      />

      <div className="divide-y divide-border/40 border-t border-b border-border/40">
        {/* 1. Persistent View Density (all 6 levels: 95%, 90%, 70%, 50%, 25%, Full) */}
        <section aria-label="View density" className="py-5 flex flex-col gap-3">
          <div>
            <h2 className="text-sm font-semibold text-text">View</h2>
            {isFocused && (
              <p className="text-xs text-dim mt-0.5">
                Saved automatically. Press <kbd className="font-mono text-text">V</kbd> to cycle.
              </p>
            )}
          </div>

          <div
            className={cn(
              'grid gap-2',
              isFocused ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3'
            )}
            role="radiogroup"
            aria-label="Select app view density"
          >
            {VIEW_MODES.map((option) => {
              const active = viewMode === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setViewMode(option.id)}
                  className={cn(
                    'rounded-xl border text-left transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                    isFocused ? 'p-3.5' : 'px-3 py-2.5',
                    active
                      ? 'border-accent bg-accent/10'
                      : 'border-border/60 bg-surface/50 hover:border-border-hover hover:bg-surface'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className={cn('text-sm font-semibold font-mono tabular-nums', active ? 'text-accent' : 'text-text')}>
                        {isMinimal ? option.shortLabel : option.label}
                      </span>
                      {option.id !== 'full' && !isMinimal && (
                        <span className="text-xs text-dim truncate">{option.name}</span>
                      )}
                    </div>
                    {active && <Check size={14} className="text-accent shrink-0" aria-hidden="true" />}
                  </div>
                  {isFocused && (
                    <p className="text-xs text-dim mt-1 leading-relaxed">
                      {option.description}
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        </section>

        {/* 2. Theme */}
        <section aria-label="Theme" className="py-5 flex flex-col gap-3">
          <h2 className="text-sm font-semibold text-text">Theme</h2>

          <div className="flex flex-wrap gap-2">
            {Object.entries(THEMES).map(([id, t]) => {
              const active = currentTheme === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTheme(id)}
                  aria-pressed={active}
                  className={cn(
                    'h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
                    active
                      ? 'border-accent bg-accent/10 text-text'
                      : 'border-border/60 bg-surface/50 text-dim hover:text-text hover:border-border-hover'
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="w-2.5 h-2.5 rounded-full border border-white/15 shrink-0"
                    style={{ backgroundColor: t.colors['--color-accent-theme'] }}
                  />
                  <span>{t.name}</span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 3. Trading Engine (if dual engine enabled) */}
        {selectedEngine && (
          <section aria-label="Trading engine" className="py-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-text">Engine</h2>
              {isFocused && keySummaryLabel && (
                <p className="text-xs text-dim mt-0.5">{keySummaryLabel}</p>
              )}
            </div>
            <EngineSwitch running={sessionActive ? true : initialStatusLoaded ? false : null} />
          </section>
        )}

        {/* 4. Quick Preferences (70% Focused mode) */}
        {isFocused && (
          <section aria-label="Quick preferences" className="py-5 flex flex-col gap-3">
            <h2 className="text-sm font-semibold text-text">Preferences</h2>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(isThrottled)}
                onClick={() => setThrottled?.(!isThrottled)}
                className={cn(
                  'h-9 px-3.5 rounded-lg border text-xs font-medium inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap',
                  isThrottled
                    ? 'border-green/40 bg-green/10 text-green'
                    : 'border-border/60 bg-surface/50 text-dim hover:text-text'
                )}
              >
                <span>Eco: {isThrottled ? 'On' : 'Off'}</span>
              </button>
              {typeof setHealthEnabled === 'function' && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(healthEnabled)}
                  onClick={() => setHealthEnabled(!healthEnabled)}
                  className={cn(
                    'h-9 px-3.5 rounded-lg border text-xs font-medium inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap',
                    healthEnabled
                      ? 'border-accent/40 bg-accent/10 text-accent'
                      : 'border-border/60 bg-surface/50 text-dim hover:text-text'
                  )}
                >
                  <span>Health Bar: {healthEnabled ? 'On' : 'Off'}</span>
                </button>
              )}
            </div>
          </section>
        )}

        {/* 5. Android / Mobile App Install */}
        <PWAInstallButton variant="row" />

        {/* 6. Access Full System Settings */}
        <section aria-label="Advanced settings" className="py-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-text">Full Settings</h2>
            {isFocused && (
              <p className="text-xs text-dim mt-0.5">
                API keys, intervals, and diagnostics.
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setViewMode('full')}
            className="h-9 px-4 rounded-lg border border-border/70 bg-surface hover:bg-surface-elevated text-xs font-semibold text-text inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <span>Open</span>
            {isFocused && <ArrowUpRight size={14} aria-hidden="true" />}
          </button>
        </section>
      </div>
    </div>
  );
};
