import React, { Suspense, memo } from 'react';
import { Drawer } from 'vaul';
import { X } from 'lucide-react';
import { cn, VisuallyHidden } from './ui/primitives';
import { shallow } from 'zustand/shallow';
import { useTradingStore } from '../store/trading';
import { isSimplifiedMode } from '../utils/viewMode.js';

/**
 * Keeps Vaul's <Drawer.Root>, backdrop overlay, and <Drawer.Content> mounted
 * OUTSIDE React <Suspense>, so switching from skeleton fallback to the lazy
 * TradeDetailModal body never unmounts the drawer, flashes blank, or replays
 * the slide-up animation.
 */
export const TradeDetailDrawerHost = memo(({
  isOpen,
  trade,
  onClose,
  fallback = null,
  children,
}) => {
  const viewMode = useTradingStore((state) => state.viewMode || 'full', shallow);
  const simplified = isSimplifiedMode(viewMode);
  const titleSymbol = trade?.symbol || 'Trade';

  return (
    <Drawer.Root
      open={Boolean(isOpen && trade)}
      onOpenChange={(open) => {
        if (!open && typeof onClose === 'function') {
          onClose();
        }
      }}
      repositionInputs={false}
      noBodyStyles
    >
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100]" />
        <Drawer.Content
          className={cn(
            'bg-background border-t border-border flex flex-col rounded-t-[32px] fixed inset-x-0 bottom-0 top-[3dvh] w-full max-w-full z-[101] focus:outline-none shadow-[0_-20px_50px_rgba(0,0,0,0.6)] lg:inset-x-auto lg:left-1/2 lg:-translate-x-1/2 lg:top-[4dvh] lg:bottom-[4dvh] lg:rounded-3xl lg:border lg:border-border/70 lg:shadow-[0_25px_80px_rgba(0,0,0,0.85)] h-auto overflow-hidden',
            simplified ? 'lg:max-w-[760px]' : 'lg:max-w-[1140px] xl:max-w-[1260px]'
          )}
        >
          {/* Persistent Drawer Handle & Accessible Title */}
          <div className="pt-1.5 pb-1 bg-background rounded-t-[32px] lg:rounded-t-3xl flex flex-col items-center shrink-0">
            <div className="w-10 h-1 bg-border rounded-full" />
            <VisuallyHidden>
              <Drawer.Title>Trade Details for {titleSymbol}</Drawer.Title>
              <Drawer.Description id="modal-description">
                Detailed view of the trade for {titleSymbol}, including P&amp;L and price levels.
              </Drawer.Description>
            </VisuallyHidden>
          </div>

          {/* Scrollable content region swaps smoothly inside the mounted drawer */}
          <div
            className="flex-1 min-h-0 w-full overflow-y-auto overflow-x-hidden no-scrollbar px-3 sm:px-5 pt-1.5 lg:px-6 lg:pt-3 pb-16 lg:pb-10 overscroll-contain"
            data-vaul-no-drag
          >
            {isOpen && trade ? (
              <Suspense
                fallback={
                  <div className="flex flex-col gap-3 min-w-0">
                    <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-border/20">
                      <span className="text-base font-black tracking-tighter text-text truncate">
                        {titleSymbol}
                      </span>
                      <Drawer.Close asChild>
                        <button
                          type="button"
                          title="Close details"
                          aria-label="Close Details"
                          className="p-1.5 shrink-0 hover:bg-white/5 rounded-xl transition-[background-color,color,transform] duration-150 text-dim hover:text-text cursor-pointer"
                        >
                          <X size={15} />
                        </button>
                      </Drawer.Close>
                    </div>
                    {fallback}
                  </div>
                }
              >
                {children}
              </Suspense>
            ) : null}
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
});

TradeDetailDrawerHost.displayName = 'TradeDetailDrawerHost';
