import React from 'react';
import { ChevronLeft } from 'lucide-react';
import { cn } from '../ui/utils';
import { ViewModeSwitcher } from '../ViewModeSwitcher';
import { EngineSwitch } from '../EngineSwitch';
import { useSelectedEngine } from '../../hooks/useSelectedEngine';
import { useTradingStore } from '../../store/trading';

/**
 * Serene, single-row header for Minimal & Clean view modes.
 * Zero badges, zero telemetry strip, zero ticker noise.
 */
export const SimplePageHeader = ({
  title,
  wrapTitleOnMobile = false,
  subtitle = null,
  backAction = null,
  showEngineSwitch = false,
  actions = null,
  className = '',
}) => {
  const selectedEngine = useSelectedEngine();
  const sessionActive = useTradingStore((s) => s.sessionActive);
  const initialStatusLoaded = useTradingStore((s) => s.initialStatusLoaded);
  const viewMode = useTradingStore((s) => s.viewMode || 'full');
  const isMinimal = viewMode === 'minimal';
  const showSubtitle = Boolean(subtitle) && !isMinimal;

  return (
    <header
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 border-b border-border/40',
        isMinimal ? 'pb-4 mb-6' : 'pb-5 mb-7',
        className
      )}
    >
      <div className={cn("flex items-center gap-3 min-w-0", wrapTitleOnMobile && "w-full sm:w-auto")}>
        {backAction && (
          <button
            type="button"
            onClick={backAction}
            aria-label="Go back"
            className="h-9 w-9 rounded-lg border border-border/60 bg-surface/60 hover:bg-surface text-dim hover:text-text flex items-center justify-center transition-colors shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <ChevronLeft size={16} />
          </button>
        )}
        <div className="min-w-0">
          <h1 className={cn("text-xl sm:text-2xl font-bold tracking-tight text-text truncate", wrapTitleOnMobile && "strategy-name")}>
            {title}
          </h1>
          {showSubtitle && (
            <p className="text-xs text-dim mt-0.5 truncate">{subtitle}</p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
        {actions}
        {showEngineSwitch && selectedEngine && (
          <EngineSwitch running={sessionActive ? true : initialStatusLoaded ? false : null} />
        )}
        <ViewModeSwitcher
          variant="popover"
          size="sm"
          showLabelsOnMobile
        />
      </div>
    </header>
  );
};
