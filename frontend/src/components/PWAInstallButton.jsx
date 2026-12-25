import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Smartphone, Download, CheckCircle2, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { cn, Tooltip } from './ui/primitives';
import { MOTION_EASE } from './ui/SmoothMotion';

function InstallGuideDialog({ isOpen, onClose, isIOS, isAndroid }) {
  const prefersReduced = useReducedMotion();

  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <AnimatePresence>
        {isOpen && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                initial={prefersReduced ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: prefersReduced ? 0 : 0.18, ease: MOTION_EASE.focus }}
                className="fixed inset-0 z-[10100] bg-black/80 w-full h-full cursor-pointer"
              />
            </Dialog.Overlay>
            <Dialog.Content className="fixed bottom-0 top-auto left-0 right-0 z-[10110] outline-none w-full max-h-[85vh] md:top-1/2 md:left-1/2 md:-translate-x-1/2 md:-translate-y-1/2 md:w-[calc(100%-2rem)] md:max-w-md">
              <motion.div
                initial={prefersReduced ? false : { opacity: 0, scale: 0.97, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={prefersReduced ? { opacity: 0 } : { opacity: 0, scale: 0.98, y: 6 }}
                transition={{ duration: prefersReduced ? 0 : 0.2, ease: MOTION_EASE.outExpo }}
                className="bg-surface border border-border rounded-t-3xl rounded-b-none md:rounded-2xl p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl overflow-y-auto"
              >
                <div className="flex items-start justify-between gap-3 mb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
                      <Smartphone size={18} />
                    </div>
                    <div>
                      <Dialog.Title className="text-sm font-bold text-text">
                        {isIOS ? 'Install on iPhone or iPad' : 'Install Momentum on Android'}
                      </Dialog.Title>
                      <Dialog.Description className="text-[11px] text-dim mt-0.5">
                        Full-screen home screen app with offline shell caching.
                      </Dialog.Description>
                    </div>
                  </div>
                  <Dialog.Close asChild>
                    <button
                      type="button"
                      aria-label="Close install guide"
                      className="text-dim hover:text-text p-1.5 rounded-lg hover:bg-surface-elevated/60 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                    >
                      <X size={16} />
                    </button>
                  </Dialog.Close>
                </div>

                {isIOS ? (
                  <ol className="space-y-2.5 text-xs text-text/90 leading-relaxed pl-4 list-decimal">
                    <li>Open this app in <strong>Safari</strong>.</li>
                    <li>Tap the <strong>Share</strong> icon in the toolbar.</li>
                    <li>Scroll down and select <strong>Add to Home Screen</strong>.</li>
                    <li>Tap <strong>Add</strong> to launch Momentum full-screen.</li>
                  </ol>
                ) : (
                  <div className="space-y-3 text-xs text-text/90 leading-relaxed">
                    <ol className="space-y-2 pl-4 list-decimal">
                      <li>Open this app in <strong>Chrome</strong>{isAndroid ? '' : ' on your Android phone'}.</li>
                      <li>Tap the <strong>three-dot menu (⋮)</strong> in the top-right corner.</li>
                      <li>Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>).</li>
                      <li>Confirm <strong>Install</strong> to add the app icon to your launcher.</li>
                    </ol>
                    <p className="text-[11px] text-dim border-t border-border/50 pt-2.5">
                      Tip: Your trading backend stays hosted on your server while the Android app gives you instant standalone access and offline UI loading.
                    </p>
                  </div>
                )}

                <Dialog.Close asChild>
                  <button
                    type="button"
                    className="mt-4 w-full h-10 rounded-xl bg-accent text-on-accent text-xs font-bold hover:opacity-95 transition-opacity cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                  >
                    Got it
                  </button>
                </Dialog.Close>
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

export function PWAInstallButton({ variant = 'card', isExpanded = true, className = '' }) {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);
  const [installing, setInstalling] = useState(false);

  const handleInstall = async () => {
    if (isInstallable) {
      setInstalling(true);
      try {
        await install();
      } finally {
        setInstalling(false);
      }
      return;
    }
    setShowGuide(true);
  };

  if (variant === 'sidebar') {
    if (isInstalled || !isInstallable) return null;
    return (
      <Tooltip content={!isExpanded ? 'Install App' : undefined} side="right">
        <button
          type="button"
          onClick={handleInstall}
          disabled={installing}
          aria-label="Install Momentum Engine App"
          data-testid="sidebar-install-app-btn"
          className={cn(
            'group w-full flex items-center py-2.5 rounded-xl font-semibold text-xs tracking-wide transition-colors duration-200 ease-[var(--ease-out-expo)] text-accent hover:bg-accent/10 relative overflow-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none cursor-pointer disabled:opacity-60',
            className
          )}
        >
          <span className="w-12 h-5 shrink-0 flex items-center justify-center">
            <Download size={18} className="shrink-0" />
          </span>
          <span
            className={cn(
              'flex-1 flex items-center justify-between pr-3 whitespace-nowrap min-w-0 transition-[opacity,transform] duration-200 ease-[var(--ease-out-expo)]',
              isExpanded ? 'opacity-100 translate-x-0' : 'opacity-0 -translate-x-1.5 pointer-events-none'
            )}
          >
            <span>Install App</span>
          </span>
        </button>
      </Tooltip>
    );
  }

  if (variant === 'row') {
    if (isInstalled) return null;
    return (
      <>
        <section
          aria-label="Install mobile app"
          className={cn('py-5 flex flex-wrap items-center justify-between gap-4', className)}
        >
          <div>
            <h2 className="text-sm font-semibold text-text">
              {isIOS ? 'iPhone App' : 'Android App'}
            </h2>
            <p className="text-xs text-dim mt-0.5">
              {isInstallable
                ? 'Install directly to your home screen.'
                : 'Add Momentum as a standalone full-screen app.'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleInstall}
            disabled={installing}
            data-testid="simplified-install-app-btn"
            className="h-9 px-4 rounded-lg bg-accent text-on-accent text-xs font-semibold inline-flex items-center gap-1.5 transition-opacity hover:opacity-95 cursor-pointer whitespace-nowrap focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none disabled:opacity-60"
          >
            <Download size={14} aria-hidden="true" />
            <span>{isInstallable ? 'Install App' : 'How to Install'}</span>
          </button>
        </section>
        <InstallGuideDialog
          isOpen={showGuide}
          onClose={() => setShowGuide(false)}
          isIOS={isIOS}
          isAndroid={isAndroid}
        />
      </>
    );
  }

  // Default: Settings card variant
  return (
    <>
      <section
        id="settings-section-mobile_app"
        className={cn(
          'bg-surface border border-border/80 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs',
          className
        )}
      >
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-accent/15 text-accent flex items-center justify-center shrink-0">
            <Smartphone size={18} />
          </div>
          <div className="min-w-0">
            <h3 className="text-xs font-bold text-text uppercase tracking-wider">
              Android &amp; Mobile App
            </h3>
            <p className="text-xs text-dim leading-relaxed mt-0.5">
              {isInstalled
                ? 'Momentum is running as an installed standalone app on this device.'
                : isInstallable
                  ? 'Install Momentum directly onto your Android home screen for full-screen access and offline shell caching.'
                  : 'Install Momentum on Android (Chrome) or iOS (Safari) to run full-screen with its own launcher icon.'}
            </p>
          </div>
        </div>

        {isInstalled ? (
          <div className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-green/10 border border-green/25 text-green text-xs font-semibold whitespace-nowrap shrink-0 self-start sm:self-center">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>Installed</span>
          </div>
        ) : (
          <button
            type="button"
            onClick={handleInstall}
            disabled={installing}
            data-testid="settings-install-app-btn"
            className="h-9 px-4 rounded-xl bg-accent text-on-accent text-xs font-bold inline-flex items-center justify-center gap-1.5 hover:opacity-95 transition-opacity whitespace-nowrap shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none disabled:opacity-60 self-start sm:self-center"
          >
            <Download size={14} aria-hidden="true" />
            <span>{isInstallable ? 'Install App' : 'How to Install'}</span>
          </button>
        )}
      </section>

      <InstallGuideDialog
        isOpen={showGuide}
        onClose={() => setShowGuide(false)}
        isIOS={isIOS}
        isAndroid={isAndroid}
      />
    </>
  );
}
