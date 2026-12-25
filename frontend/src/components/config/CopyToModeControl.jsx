import React, { useState, useRef } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ArrowRightLeft, ChevronDown } from 'lucide-react';
import { cn } from '../ui/primitives';
import { shouldIgnoreTapClick } from '../../utils/tapGuard.js';

const MODE_STYLE = {
  live: {
    dot: 'bg-green',
    text: 'text-green',
    btn: 'border-green/35 text-green hover:bg-green/10 hover:border-green/60',
  },
  testnet: {
    dot: 'bg-accent',
    text: 'text-accent',
    btn: 'border-accent/35 text-accent hover:bg-accent/10 hover:border-accent/60',
  },
  paper: {
    dot: 'bg-dim',
    text: 'text-text',
    btn: 'border-border text-dim hover:text-text hover:border-accent/50 hover:bg-white/5',
  },
};

export function CopyToModeControl({
  targetModes = [],
  onCopyToMode,
  disabled = false,
  loading = false,
  size = 'sm',
  labelPrefix = 'Copy to',
  menuLabel = 'Copy to mode',
  testId = 'copy-to-mode-control',
  className = '',
  align = 'end',
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);

  if (!Array.isArray(targetModes) || targetModes.length === 0) return null;

  const isDisabled = disabled || loading;
  const sizeClass = size === 'xs'
    ? 'px-2 py-1 rounded-lg text-[11px] font-bold'
    : 'min-h-[38px] sm:min-h-0 sm:h-8 px-3 rounded-lg text-xs font-semibold';

  if (targetModes.length === 1) {
    const target = targetModes[0];
    const tone = MODE_STYLE[target.id] || MODE_STYLE.paper;
    return (
      <button
        type="button"
        data-testid={testId}
        disabled={isDisabled}
        onClick={(e) => {
          e.stopPropagation();
          if (shouldIgnoreTapClick(e)) return;
          onCopyToMode?.(target);
        }}
        title={`${labelPrefix} ${target.label} mode${target.isCrossEngine ? ` (${target.label} engine preset library)` : ''}`}
        className={cn(
          'border inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed',
          sizeClass,
          tone.btn,
          className
        )}
      >
        <ArrowRightLeft size={size === 'xs' ? 10 : 12} className="shrink-0" />
        <span>{loading ? 'Copying…' : `${labelPrefix} ${target.label}`}</span>
      </button>
    );
  }

  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-testid={testId}
          disabled={isDisabled}
          onPointerDown={(e) => {
            if (!isDisabled && e.button === 0 && !e.ctrlKey) {
              e.preventDefault();
            }
          }}
          onClick={(e) => {
            e.stopPropagation();
            if (isDisabled || shouldIgnoreTapClick(e)) return;
            setOpen((prev) => !prev);
          }}
          title="Copy strategy preset to another trading mode"
          className={cn(
            'border border-border text-dim hover:text-accent hover:border-accent/50 hover:bg-accent/5 inline-flex items-center justify-center gap-1 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed',
            sizeClass,
            className
          )}
        >
          <ArrowRightLeft size={size === 'xs' ? 10 : 12} className="shrink-0" />
          <span>{loading ? 'Copying…' : menuLabel}</span>
          <ChevronDown size={size === 'xs' ? 10 : 11} className="shrink-0 opacity-80" />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          sideOffset={6}
          onPointerDownOutside={(e) => {
            if (triggerRef.current && e.target instanceof Node && triggerRef.current.contains(e.target)) {
              e.preventDefault();
            }
          }}
          onClick={(e) => e.stopPropagation()}
          className="z-[220] min-w-[168px] rounded-xl border border-border bg-surface p-1 shadow-2xl text-xs animate-in fade-in zoom-in-95 duration-100"
        >
          <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-dim">
            Copy to trading mode
          </div>
          {targetModes.map((target) => {
            const tone = MODE_STYLE[target.id] || MODE_STYLE.paper;
            return (
              <DropdownMenu.Item
                key={target.id}
                data-testid={`${testId}-option-${target.id}`}
                onSelect={() => onCopyToMode?.(target)}
                className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg font-semibold text-text hover:bg-white/5 focus:bg-white/10 focus:outline-none cursor-pointer"
              >
                <span className="inline-flex items-center gap-2">
                  <span className={cn('w-2 h-2 rounded-full shrink-0', tone.dot)} />
                  <span className={tone.text}>{target.label}</span>
                </span>
                {target.isCrossEngine && (
                  <span className="text-[9.5px] font-mono text-dim">Engine</span>
                )}
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export default CopyToModeControl;
