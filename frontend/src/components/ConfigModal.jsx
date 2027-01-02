import { dualEngineEnabled, engineStorageKey } from '../utils/engineMode.js'
import { useSelectedEngine } from '../hooks/useSelectedEngine'
import React, { useCallback, useEffect, useMemo, useState, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import { motion, AnimatePresence } from 'framer-motion'
import { X, Plus, Trash2, Save, FolderOpen, Search, Settings2, ShieldCheck, Clock, CheckCircle2, Check, Zap, XCircle, Activity, LayoutGrid, Briefcase, TrendingUp, Target, ArrowRight, Copy, RefreshCw, ClipboardPaste, Download, Upload, Info, AlertTriangle, Lock, Sparkles, Award, MoreHorizontal, MoreVertical, SlidersHorizontal, ChevronDown, ChevronRight, Layers, Edit3, Filter, GitMerge, GitCompareArrows } from 'lucide-react'
import { cn, Btn, Tooltip, PaperBadge, DemoBadge, LiveBadge, CopyButton, VisuallyHidden, ModalAlertTicker, StatCard, BrandedSelect } from './ui/primitives'
import { SmoothCollapse, SmoothSwap, SmoothHeightContainer, MotionSegmentedPill } from './ui/SmoothMotion'
import { usePersistedFilter } from '../hooks/usePersistedFilter'
import * as Switch from '@radix-ui/react-switch'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { ConfirmationModal } from './ConfirmationModal'
import { lazyWithRetry } from '../lib/lazy'
import PresetDiffCompareModal from './PresetDiffCompareModal'
import { InlineSearchBar, InlineSearchTrigger } from './InlineExpandableSearch'
import { SearchableJsonEditor } from './SearchableJsonEditor'
import { CONFIG_LIMITS } from '../constants/configLimits'
import { settingsAPI, presetsAPI, sessionAPI, smartOptimizerAPI, sessionConfigAllowedKeys, formatApiErrorMessage } from '../api/client'
import { useTradingStore, getEngineSnapshotData } from '../store/trading'
import { shallow } from 'zustand/shallow'
import { isSignalLayer } from '../utils/signalIdentity.js'
import {
  toggleEntrySignalWithExclusivity,
  trimExclusiveGroupToSingle,
  groupSignalsForDisplay,
} from '../utils/entrySignalGroups.js'
import { analyzeConfigPatch, isLikelyPartialConfigPatch } from '../utils/configPatch.js'
import { resolveStrategyConfig } from '../utils/strategyConfig.js'
import {
  buildIsolatedStrategyExport,
  buildIsolatedPresetRecord,
  buildExportFilename,
  classifyImportedPayload,
  buildSafeReplacementConfig,
} from '../utils/configPortability.js'
import { shouldIgnoreTapClick } from '../utils/tapGuard.js'
import {
  buildActiveConfigPromotionUpdate,
  buildPromotedPresetPayload,
  formatRiskPct,
  summarizePromotionChanges,
} from '../utils/strategyPromotion.js'
import { buildPromotionEventPayload } from '../utils/promotionTimeline.js'
import { sanitizeSlotAndTunePatch } from '../utils/strategyTuning.js'
import { usePromotionEvents } from '../hooks/usePromotionEvents'
import { ActiveSummaryPanel } from './config/ActiveSummaryPanel'
import { DraggableSectionList } from './config/DraggableSectionList'
import { CopyToModeControl } from './config/CopyToModeControl'
import {
  getAvailableCopyTargetModes,
  buildModeConvertedPresetPayload,
  normalizeTradingMode,
  formatTradingModeLabel,
} from '../utils/presetModeCopy.js'
import {
  buildPresetRuntimeContext,
  filterAndGroupPresets,
  formatRelativePresetAge,
  partitionSelectedPresetsForDeletion,
  resolvePresetRuntimeStatus,
} from '../utils/presetFiltering.js'
import {
  formatStopLossDescriptor,
  formatTakeProfitDescriptor,
} from '../utils/strategySummary.js'
import {
  TAB_SECTION_DEFAULTS,
  loadPersistedSectionOrders,
  savePersistedSectionOrders,
  areSectionOrderMapsEqual,
  reconcileSectionOrdersWithServer,
  createDebouncedSectionOrderSaver,
} from '../utils/configSectionOrder.js'
import {
  STRATEGY_NAME_CHAR_LIMITS,
  generateSmartNameSuggestions,
  generateSmartStrategyName,
  getWatchlistScopeDescriptor,
  isGenericStrategyName,
  sanitizeStrategyLabel,
} from '../utils/smartStrategyNaming.js'
import {
  EMPTY_ARRAY,
  EMPTY_OBJECT,
  fmtUSD,
  TAB_ERROR_MAP,
  SECTION_ERROR_MAP,
  TAB_LABELS,
  EDITOR_TABS,
  SECTION_LABELS,
  findTabForSectionId,
  formatLastEditedLabel,
  readStoredLastEditedLocation,
  SIGNALS,
  getBaseSignalType,
  getSignalParamsSchema,
  TOOLTIPS,
  computePresetDiff,
  buildUniquePresetName,
  flattenConfig,
  coerceAndSanitizeConfig,
} from './config/configConstants'
import {
  InfoHelpButton,
  InfoDropdownBox,
  CollapsibleHelpTitle,
  CollapsibleSection,
  Toggle,
  ConfigField,
  SectionTabs,
} from './config/ConfigPrimitives'

const ScanTab = lazyWithRetry(() => import('./config/tabs/ScanTab').then(m => ({ default: m.ScanTab })))
const StrategyTab = lazyWithRetry(() => import('./config/tabs/StrategyTab').then(m => ({ default: m.StrategyTab })))
const RiskTab = lazyWithRetry(() => import('./config/tabs/RiskTab').then(m => ({ default: m.RiskTab })))
const EnvTab = lazyWithRetry(() => import('./config/tabs/EnvTab').then(m => ({ default: m.EnvTab })))
const PresetsTab = lazyWithRetry(() => import('./config/tabs/PresetsTab').then(m => ({ default: m.PresetsTab })))
const SmartAutoDiscoveryPanel = lazyWithRetry(() => import('./config/SmartAutoDiscoveryPanel').then(m => ({ default: m.SmartAutoDiscoveryPanel })))
const BacktestWorkbenchPanel = lazyWithRetry(() => import('./config/BacktestWorkbenchPanel').then(m => ({ default: m.BacktestWorkbenchPanel })))
const SavePresetModal = lazyWithRetry(() => import('./config/SavePresetModal').then(m => ({ default: m.SavePresetModal })))

const ConfigTabFallback = () => (
  <div className="flex flex-col gap-3 py-4 animate-pulse" aria-busy="true">
    <div className="h-14 rounded-xl bg-surface-2/60 border border-border/35" />
    <div className="h-24 rounded-xl bg-surface-2/50 border border-border/30" />
    <div className="h-16 rounded-xl bg-surface-2/40 border border-border/25" />
  </div>
);

export const ConfigModal = ({ initialConfig, onSave, onClose, isEdit = false, loading = false, initialEditingVariantIndex = null, baseConfig = null }) => {
  const selectedEngine = useSelectedEngine();
  const { addAlert, isThrottled, wsStatus, isSyncingOnResume, sessionActive, sessionPaused, pausedStrategies, activeTrades, liveSessionConfig, lifetimeAnalytics, fetchLifetimeAnalytics, apiStatus, sessionList, tradeHistory, fetchTradeHistory, strategyId, updateConfig, viewMode } = useTradingStore(state => ({
    addAlert: state.addAlert,
    isThrottled: state.isThrottled,
    wsStatus: state.wsStatus,
    isSyncingOnResume: state.isSyncingOnResume,
    sessionActive: state.sessionActive,
    sessionPaused: state.sessionPaused,
    pausedStrategies: state.pausedStrategies,
    activeTrades: state.activeTrades,
    liveSessionConfig: state.config,
    lifetimeAnalytics: state.lifetimeAnalytics,
    fetchLifetimeAnalytics: state.fetchLifetimeAnalytics,
    apiStatus: state.apiStatus,
    sessionList: state.sessionList,
    tradeHistory: state.tradeHistory,
    fetchTradeHistory: state.fetchTradeHistory,
    strategyId: state.strategyId,
    updateConfig: state.updateConfig,
    viewMode: state.viewMode || 'full',
  }), shallow);

  const presetSearchInputRef = useRef(null);

  // Variant editing state: enables editing a variant's configuration while strictly preserving base config
  const [editingVariantIdx, setEditingVariantIdx] = useState(initialEditingVariantIndex ?? null);
  const [baseConfigBackup, setBaseConfigBackup] = useState(() => {
    if (initialEditingVariantIndex !== null && baseConfig) {
      return flattenConfig(baseConfig);
    }
    return null;
  });

  // Save As New Preset dialog state
  const [saveModalState, setSaveModalState] = useState({
    isOpen: false,
    preset: null,
    defaultName: '',
    configSummary: null
  });

  const isResuming = isThrottled || wsStatus !== 'live' || isSyncingOnResume;
  const showResumingFeedback = sessionActive && isResuming;
  // UX-MOBILE: Virtual-keyboard-aware viewport + isolated scrollBody centering + outer scroll lock + Prev/Next/Done stepper
  const [isInputFocused, setIsInputFocused] = useState(false);
  const [footerUtilityShielded, setFooterUtilityShielded] = useState(false);
  const [vvHeight, setVvHeight] = useState(null);
  const [vvOffsetTop, setVvOffsetTop] = useState(0);
  const blurCheckTimerRef = useRef(null);
  const footerShieldTimerRef = useRef(null);
  const footerClickShieldUntilRef = useRef(0);
  const primaryActionPointerDownRef = useRef(false);
  const modalRef = React.useRef(null);
  const scrollBodyRef = React.useRef(null);

  const resetOuterScroll = React.useCallback(() => {
    if (typeof window === 'undefined') return;
    const root = modalRef.current;
    if (root) {
      if (root.scrollTop !== 0) root.scrollTop = 0;
      if (root.scrollLeft !== 0) root.scrollLeft = 0;
      let ancestor = root.parentElement;
      while (ancestor && ancestor !== document.body && ancestor !== document.documentElement) {
        if (ancestor.scrollTop !== 0) ancestor.scrollTop = 0;
        if (ancestor.scrollLeft !== 0) ancestor.scrollLeft = 0;
        if (ancestor.getAttribute?.('role') === 'dialog' || ancestor.hasAttribute?.('data-vaul-drawer')) {
          break;
        }
        ancestor = ancestor.parentElement;
      }
    }
    if (window.innerWidth < 768 && (window.scrollY !== 0 || window.scrollX !== 0 || document.documentElement.scrollTop !== 0 || document.body.scrollTop !== 0)) {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      document.body.scrollTop = 0;
    }
  }, []);

  const scrollFieldIntoBody = React.useCallback((target) => {
    resetOuterScroll();
    const container = scrollBodyRef.current;
    if (!target || !container || !container.contains(target)) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const padding = 14;
    const isComfortablyVisible =
      targetRect.top >= containerRect.top + padding &&
      targetRect.bottom <= containerRect.bottom - padding;
    if (!isComfortablyVisible) {
      const offsetWithinScroll = targetRect.top - containerRect.top;
      const desiredTop = Math.max(0, container.scrollTop + offsetWithinScroll - Math.max(24, (container.clientHeight - targetRect.height) * 0.35));
      if (typeof container.scrollTo === 'function') {
        container.scrollTo({ top: desiredTop, behavior: 'smooth' });
      } else {
        container.scrollTop = desiredTop;
      }
    }
  }, [resetOuterScroll]);

  const handleInputFocus = React.useCallback((e) => {
    const target = e?.target;
    if (!target) return;
    requestAnimationFrame(() => {
      try {
        scrollFieldIntoBody(target);
      } catch {}
    });
    // Re-clamp outer containers and re-center inside scrollBody after mobile keyboard / dropdown animation settles
    setTimeout(() => {
      resetOuterScroll();
      if (document.activeElement === target) {
        try {
          scrollFieldIntoBody(target);
        } catch {}
      }
    }, 220);
  }, [resetOuterScroll, scrollFieldIntoBody]);

  useEffect(() => {
    const root = modalRef.current;
    if (!root) return;

    const dialogAncestor = root.closest?.('[role="dialog"], [data-vaul-drawer]') || root.parentElement;

    const isEditableTarget = (el) => {
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };

    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const handleViewportResize = () => {
      if (!vv) return;
      const isSmallScreen = window.innerWidth < 768;
      if (!isSmallScreen) {
        setVvHeight(null);
        setVvOffsetTop(0);
        return;
      }
      const heightDiff = Math.round(window.innerHeight - vv.height);
      const offsetTop = Math.max(0, Math.round(vv.offsetTop || 0));
      const viewportShrunkOrPanned = heightDiff > 90 || offsetTop > 2;
      const clampedHeight = Math.max(240, Math.min(Math.round(vv.height), Math.max(240, window.innerHeight - offsetTop)));
      setVvHeight(viewportShrunkOrPanned ? clampedHeight : null);
      setVvOffsetTop(offsetTop);
      requestAnimationFrame(resetOuterScroll);
    };

    const onFocusIn = (e) => {
      if (isEditableTarget(e.target)) {
        primaryActionPointerDownRef.current = false;
        if (blurCheckTimerRef.current) clearTimeout(blurCheckTimerRef.current);
        setIsInputFocused(true);
        handleInputFocus(e);
        setTimeout(handleViewportResize, 80);
      }
    };

    const onFocusOut = () => {
      if (blurCheckTimerRef.current) clearTimeout(blurCheckTimerRef.current);
      if (primaryActionPointerDownRef.current) return;
      blurCheckTimerRef.current = setTimeout(() => {
        if (primaryActionPointerDownRef.current) return;
        const active = document.activeElement;
        const stillFocused = isEditableTarget(active) && root.contains(active);
        setIsInputFocused(stillFocused);
        if (!stillFocused) {
          resetOuterScroll();
          handleViewportResize();
        }
      }, 120);
    };

    // Native <select> pickers on mobile can pan visualViewport / raise outer containers without blurring after selection
    const onNativeSelectChange = (e) => {
      if (e.target?.tagName === 'SELECT') {
        if (typeof window !== 'undefined' && window.innerWidth < 768) {
          setTimeout(() => {
            if (document.activeElement === e.target && typeof e.target.blur === 'function') {
              e.target.blur();
            }
            resetOuterScroll();
            handleViewportResize();
          }, 60);
        } else {
          resetOuterScroll();
        }
      }
    };

    const onOuterScrollGuard = (e) => {
      const target = e.target;
      if (target && target !== scrollBodyRef.current && !scrollBodyRef.current?.contains(target)) {
        if (target === root || target === root.parentElement || target === dialogAncestor) {
          if (target.scrollTop !== 0) target.scrollTop = 0;
          if (target.scrollLeft !== 0) target.scrollLeft = 0;
        }
      }
    };

    const onWindowScrollGuard = () => {
      if (typeof window !== 'undefined' && window.innerWidth < 768) {
        resetOuterScroll();
      }
    };

    root.addEventListener('focusin', onFocusIn);
    root.addEventListener('focusout', onFocusOut);
    root.addEventListener('change', onNativeSelectChange);
    root.addEventListener('scroll', onOuterScrollGuard, true);
    if (dialogAncestor && dialogAncestor !== root) {
      dialogAncestor.addEventListener('scroll', onOuterScrollGuard, true);
    }
    window.addEventListener('scroll', onWindowScrollGuard, { passive: true });

    if (vv) {
      vv.addEventListener('resize', handleViewportResize);
      vv.addEventListener('scroll', handleViewportResize);
    }

    return () => {
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      root.removeEventListener('change', onNativeSelectChange);
      root.removeEventListener('scroll', onOuterScrollGuard, true);
      if (dialogAncestor && dialogAncestor !== root) {
        dialogAncestor.removeEventListener('scroll', onOuterScrollGuard, true);
      }
      window.removeEventListener('scroll', onWindowScrollGuard);
      if (blurCheckTimerRef.current) clearTimeout(blurCheckTimerRef.current);
      if (footerShieldTimerRef.current) clearTimeout(footerShieldTimerRef.current);
      if (vv) {
        vv.removeEventListener('resize', handleViewportResize);
        vv.removeEventListener('scroll', handleViewportResize);
      }
    };
  }, [handleInputFocus, resetOuterScroll]);

  const stepFocusedField = React.useCallback((direction) => {
    const root = modalRef.current;
    if (!root) return;
    const focusables = Array.from(root.querySelectorAll('input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])'))
      .filter(el => el.offsetParent !== null);
    if (focusables.length === 0) return;
    const currentIdx = focusables.indexOf(document.activeElement);
    const nextIdx = currentIdx === -1
      ? 0
      : (currentIdx + direction + focusables.length) % focusables.length;
    const nextEl = focusables[nextIdx];
    nextEl?.focus();
    if (nextEl?.tagName === 'INPUT' && typeof nextEl.select === 'function') {
      try { nextEl.select(); } catch {}
    }
  }, []);

  const isFooterActionShielded = React.useCallback(() => {
    return Date.now() < footerClickShieldUntilRef.current;
  }, []);

  const dismissMobileKeyboard = React.useCallback(() => {
    // Shield newly revealed footer utility buttons (Cancel/Reset/Copy/Paste/Patch)
    // against synthetic ghost-clicks when the keyboard accessory bar swaps out.
    footerClickShieldUntilRef.current = Date.now() + 450;
    setFooterUtilityShielded(true);
    if (footerShieldTimerRef.current) clearTimeout(footerShieldTimerRef.current);
    footerShieldTimerRef.current = setTimeout(() => {
      setFooterUtilityShielded(false);
    }, 360);

    if (blurCheckTimerRef.current) {
      clearTimeout(blurCheckTimerRef.current);
      blurCheckTimerRef.current = null;
    }

    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    const hideAccessoryBar = () => setIsInputFocused(false);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(hideAccessoryBar);
    } else {
      hideAccessoryBar();
    }
    setTimeout(resetOuterScroll, 60);
  }, [resetOuterScroll]);

  const [expandedHelpMap, setExpandedHelpMap] = useState({});
  const toggleHelpKey = React.useCallback((key) => {
    setExpandedHelpMap(prev => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const [initialDraftData] = useState(() => {
    if (isEdit || initialEditingVariantIndex !== null) return null;
    try {
      const savedDraft = sessionStorage.getItem(engineStorageKey('config_draft'));
      if (!savedDraft) return null;
      const parsed = JSON.parse(savedDraft);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch (e) {
      console.error('[ConfigModal] Failed to parse draft:', e);
    }
    return null;
  });

  const initialDraftRestored = !!initialDraftData;

  const [cfg, setCfg] = useState(() => {
    if (initialDraftData) {
      return flattenConfig(initialDraftData);
    }
    return flattenConfig(initialConfig);
  });

  const [isDirty, setIsDirty] = useState(initialDraftRestored);
  const [hasPendingSessionChanges, setHasPendingSessionChanges] = useState(initialDraftRestored);
  const isDirtyRef = useRef(isDirty);
  const hasPendingSessionChangesRef = useRef(hasPendingSessionChanges);
  const hasUserLocalOverrideRef = useRef(initialDraftRestored);
  const prevInitialVariantPropRef = useRef(initialEditingVariantIndex);
  const prevIsEditPropRef = useRef(isEdit);
  const suppressDraftSaveRef = useRef(false);

  useEffect(() => {
    isDirtyRef.current = isDirty;
  }, [isDirty]);

  useEffect(() => {
    hasPendingSessionChangesRef.current = hasPendingSessionChanges;
  }, [hasPendingSessionChanges]);

  useEffect(() => {
    const propModeChanged =
      initialEditingVariantIndex !== prevInitialVariantPropRef.current ||
      isEdit !== prevIsEditPropRef.current;
    prevInitialVariantPropRef.current = initialEditingVariantIndex;
    prevIsEditPropRef.current = isEdit;

    if (propModeChanged) {
      hasUserLocalOverrideRef.current = false;
      setHasPendingSessionChanges(false);
      setEditingVariantIdx(initialEditingVariantIndex ?? null);
      setBaseConfigBackup(initialEditingVariantIndex !== null && baseConfig ? flattenConfig(baseConfig) : null);
      if (initialConfig) {
        setCfg(flattenConfig(initialConfig));
      }
      if (isEdit || initialEditingVariantIndex !== null) {
        const lastLoc = lastEditedLocationRef.current;
        if (lastLoc?.tab && EDITOR_TABS.has(lastLoc.tab)) {
          setSection(lastLoc.tab);
          if (lastLoc.sectionId) {
            setOpenSectionId(lastLoc.sectionId);
          }
        } else {
          setSection('summary');
        }
      }
      return;
    }

    if (
      !hasUserLocalOverrideRef.current &&
      !hasPendingSessionChangesRef.current &&
      !isDirtyRef.current &&
      editingVariantIdx === null
    ) {
      // initialConfig is a variant snapshot when this modal was opened through
      // a variant card. Returning to the base must never hydrate from it again.
      const rootSnapshot = initialEditingVariantIndex !== null ? baseConfig : initialConfig;
      if (rootSnapshot) {
        setCfg(flattenConfig(rootSnapshot));
      }
    }
  }, [initialConfig, initialEditingVariantIndex, baseConfig, isEdit, editingVariantIdx]);

  useEffect(() => {
    fetchLifetimeAnalytics(cfg?.paper_mode ? 'paper' : 'live');
  }, [fetchLifetimeAnalytics, cfg?.paper_mode]);

  const [section, setSection] = useState(() => {
    if (isEdit || initialEditingVariantIndex !== null) {
      return readStoredLastEditedLocation().tab;
    }
    return 'summary';
  })
  const [presetLoaded, setPresetLoaded] = useState(false)
  const [presets, setPresets] = useState(() => {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(engineStorageKey('cached_presets_list'));
      const parsed = raw ? JSON.parse(raw) : null;
      return Array.isArray(parsed)
        ? parsed.filter(p => p && typeof p === 'object' && typeof p.name === 'string')
        : [];
    } catch {
      return [];
    }
  })
  const [presetsLoading, setPresetsLoading] = useState(false)
  const [presetsLoadError, setPresetsLoadError] = useState(null)
  const presetsSyncedRef = useRef(false)
  const presetsFetchAbortRef = useRef(null)
  const [presetName, setPresetName] = useState('')
  const [errors, setErrors] = useState({})
  const [saveSuccess, setSaveSuccess] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const [symbolSearch, setSymbolSearch] = useState('')
  const [testnetConfigured, setTestnetConfigured] = useState(false)
  const [liveConfigured, setLiveConfigured] = useState(false)
  const [modeWarning, setModeWarning] = useState(null)
  const [loadedPresetName, setLoadedPresetName] = useState(() => {
    if (initialEditingVariantIndex !== null) {
      return baseConfig?.strategy_label || null;
    }
    const stored = typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(engineStorageKey('loaded_preset_name')) : null;
    if (isEdit) {
      return stored && stored === initialConfig?.strategy_label ? stored : null;
    }
    if (initialDraftRestored) {
      return stored || null;
    }
    if (stored && (!initialConfig?.strategy_label || initialConfig.strategy_label === stored)) {
      return stored;
    }
    return null;
  });
  const [presetToDelete, setPresetToDelete] = useState(null);
  const [bulkDeleteConfirmState, setBulkDeleteConfirmState] = useState(null);
  const [compareModalState, setCompareModalState] = useState({ open: false, leftId: '__active__', rightId: '', activeSnapshot: null });
  const [presetSearch, setPresetSearch] = useState('');
  const [presetSearchOpen, setPresetSearchOpen] = useState(false);
  const [activeGroupExpanded, setActiveGroupExpanded] = usePersistedFilter('presets_group_active_expanded', true);
  const [addedGroupExpanded, setAddedGroupExpanded] = usePersistedFilter('presets_group_added_expanded', true);
  const [libraryExpanded, setLibraryExpanded] = usePersistedFilter('presets_group_other_expanded', false);
  const [recentExpanded, setRecentExpanded] = usePersistedFilter('presets_group_recent_expanded', false);
  const [searchGroupOverrides, setSearchGroupOverrides] = useState({});
  useEffect(() => {
    setSearchGroupOverrides({});
  }, [presetSearch]);
  const [selectedPresetNames, setSelectedPresetNames] = useState(new Set());
  const [presetTabFilter, setPresetTabFilter] = usePersistedFilter('presets_mode_filter', 'all', ['all', 'live', 'testnet', 'paper', 'variants']); // 'all' | 'live' | 'testnet' | 'paper' | 'variants'
  const [presetUsageFilter, setPresetUsageFilter] = usePersistedFilter('presets_usage_filter', 'all', ['all', 'active', 'added', 'recent', 'other']); // 'all' | 'active' | 'added' | 'recent' | 'other'
  const [presetScopeFilter, setPresetScopeFilter] = usePersistedFilter('presets_scope_filter', 'all', ['all', 'dynamic', 'static']);
  const [presetTimeframeFilter, setPresetTimeframeFilter] = usePersistedFilter('presets_timeframe_filter', 'all');
  const [presetSideFilter, setPresetSideFilter] = usePersistedFilter('presets_side_filter', 'all', ['all', 'both', 'long', 'short']);
  const [presetBacktestFilter, setPresetBacktestFilter] = usePersistedFilter('presets_backtest_filter', 'all', ['all', 'with_bt', 'without_bt']);
  const [presetSortBy, setPresetSortBy] = usePersistedFilter('presets_sort_by', 'default', ['default', 'newest', 'oldest', 'name_asc', 'name_desc', 'risk_asc', 'risk_desc']);
  const [presetFiltersExpanded, setPresetFiltersExpanded] = usePersistedFilter('presets_filters_expanded', false);
  const handleTogglePresetFilters = React.useCallback(() => {
    setPresetFiltersExpanded((prev) => !prev);
  }, [setPresetFiltersExpanded]);
  const resetPresetSecondaryFilters = React.useCallback(() => {
    setPresetTabFilter('all');
    setPresetScopeFilter('all');
    setPresetTimeframeFilter('all');
    setPresetSideFilter('all');
    setPresetBacktestFilter('all');
    setPresetSortBy('default');
  }, [setPresetTabFilter, setPresetScopeFilter, setPresetTimeframeFilter, setPresetSideFilter, setPresetBacktestFilter, setPresetSortBy]);
  const [recentlyUsedNames, setRecentlyUsedNames] = useState(() => {
    try {
      const stored = localStorage.getItem(engineStorageKey('recently_used_presets'));
      return stored ? JSON.parse(stored) : [];
    } catch (e) {
      return [];
    }
  });

  const recordRecentlyUsed = React.useCallback((name) => {
    if (!name) return;
    setRecentlyUsedNames((prev) => {
      const updated = [name, ...prev.filter(n => n !== name)].slice(0, 10);
      try {
        localStorage.setItem(engineStorageKey('recently_used_presets'), JSON.stringify(updated));
      } catch (e) {}
      return updated;
    });
  }, []);

  const [recentlyAddedEntries, setRecentlyAddedEntries] = useState(() => {
    try {
      const stored = localStorage.getItem(engineStorageKey('recently_added_presets'));
      const parsed = stored ? JSON.parse(stored) : [];
      return Array.isArray(parsed)
        ? parsed.filter((entry) => entry && typeof entry.name === 'string' && entry.name.trim())
        : [];
    } catch (e) {
      return [];
    }
  });

  const recordRecentlyAdded = React.useCallback((namesOrName) => {
    const incoming = (Array.isArray(namesOrName) ? namesOrName : [namesOrName])
      .map((n) => String(n || '').trim())
      .filter(Boolean);
    if (incoming.length === 0) return;
    const now = Date.now();
    setRecentlyAddedEntries((prev) => {
      const incomingSet = new Set(incoming);
      const next = [
        ...incoming.map((name, idx) => ({ name, ts: now + (incoming.length - idx) })),
        ...(Array.isArray(prev) ? prev.filter((e) => e && !incomingSet.has(e.name)) : []),
      ].slice(0, 40);
      try {
        localStorage.setItem(engineStorageKey('recently_added_presets'), JSON.stringify(next));
      } catch (e) {}
      if (typeof window !== 'undefined') {
        setTimeout(() => window.dispatchEvent(new CustomEvent('presets:updated')), 0);
      }
      return next;
    });
  }, []);

  const { recentlyAddedNames, addedTsByName } = useMemo(() => {
    const names = [];
    const tsMap = new Map();
    for (const entry of recentlyAddedEntries) {
      if (!entry?.name) continue;
      names.push(entry.name);
      const ts = Number(entry.ts || 0);
      if (Number.isFinite(ts) && ts > 0 && !tsMap.has(entry.name)) {
        tsMap.set(entry.name, ts);
      }
    }
    return { recentlyAddedNames: names, addedTsByName: tsMap };
  }, [recentlyAddedEntries]);
  const [showPasteOverlay, setShowPasteOverlay] = useState(false);
  const pasteEditorRef = useRef(null);
  const [pasteValue, setPasteValue] = useState('');
  const [pasteError, setPasteError] = useState(null);
  const [pasteMode, setPasteMode] = useState('patch');
  const [pasteModeManual, setPasteModeManual] = useState(false);
  const [pasteTargetLabel, setPasteTargetLabel] = useState('__base__');
  const [pastePresetName, setPastePresetName] = useState('');
  const [pastePreserveVariants, setPastePreserveVariants] = useState(true);
  const [pasteSourceLabel, setPasteSourceLabel] = useState('Clipboard');
  const [isPatchingLive, setIsPatchingLive] = useState(false);
  const [isImportingSafeAction, setIsImportingSafeAction] = useState(false);
  const [isCopyingToMode, setIsCopyingToMode] = useState(false);
  const [openSectionId, setOpenSectionId] = useState(() => {
    if (isEdit || initialEditingVariantIndex !== null) {
      return readStoredLastEditedLocation().sectionId;
    }
    return null;
  });
  const [lastEditedLocation, setLastEditedLocation] = useState(() => readStoredLastEditedLocation());
  const lastEditedLocationRef = useRef(lastEditedLocation);
  useEffect(() => {
    lastEditedLocationRef.current = lastEditedLocation;
  }, [lastEditedLocation]);

  const currentSectionRef = useRef(section);
  currentSectionRef.current = section;
  const openSectionIdRef = useRef(openSectionId);
  openSectionIdRef.current = openSectionId;

  const recordLastEditedLocation = React.useCallback((tabId, sectionId = null) => {
    const inferredTab = sectionId ? (findTabForSectionId(sectionId) || tabId) : tabId;
    if (!inferredTab || !EDITOR_TABS.has(inferredTab)) return;
    const normalizedSection = sectionId && findTabForSectionId(sectionId) === inferredTab ? sectionId : null;
    setLastEditedLocation(prev => {
      if (prev.tab === inferredTab && prev.sectionId === normalizedSection) return prev;
      const next = { tab: inferredTab, sectionId: normalizedSection };
      lastEditedLocationRef.current = next;
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('config_last_edited_location', JSON.stringify(next));
        }
      } catch {}
      return next;
    });
  }, []);

  const [sectionOrderMap, setSectionOrderMap] = useState(() => loadPersistedSectionOrders());
  const sectionOrderMapRef = useRef(sectionOrderMap);
  sectionOrderMapRef.current = sectionOrderMap;
  const sectionOrderVersionRef = useRef(0);
  const sectionOrderSaver = useMemo(
    () => createDebouncedSectionOrderSaver({
      savePrefs: (prefs) => settingsAPI.updateUiPreferences(prefs),
      debounceMs: 250,
    }),
    []
  );

  useEffect(() => {
    let active = true;
    reconcileSectionOrdersWithServer({
      localOrderMap: sectionOrderMapRef.current,
      fetchPrefs: () => settingsAPI.getUiPreferences(),
      savePrefs: (prefs) => settingsAPI.updateUiPreferences(prefs),
      getVersion: () => sectionOrderVersionRef.current,
    }).then((result) => {
      if (!active || result?.status !== 'hydrated') return;
      if (!areSectionOrderMapsEqual(sectionOrderMapRef.current, result.orderMap)) {
        sectionOrderMapRef.current = result.orderMap;
        setSectionOrderMap(result.orderMap);
      }
    });

    const handlePageHide = () => {
      sectionOrderSaver.flush();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', handlePageHide);
    }

    return () => {
      active = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', handlePageHide);
      }
      sectionOrderSaver.flush();
    };
  }, [sectionOrderSaver]);

  const handleReorderTabSections = React.useCallback((tabId, nextOrder) => {
    sectionOrderVersionRef.current += 1;
    const updated = { ...sectionOrderMapRef.current, [tabId]: nextOrder };
    const normalized = savePersistedSectionOrders(updated);
    sectionOrderMapRef.current = normalized;
    setSectionOrderMap(normalized);
    sectionOrderSaver.schedule(normalized);
  }, [sectionOrderSaver]);

  const handleResetTabSections = React.useCallback((tabId) => {
    sectionOrderVersionRef.current += 1;
    const updated = {
      ...sectionOrderMapRef.current,
      [tabId]: TAB_SECTION_DEFAULTS[tabId] || sectionOrderMapRef.current[tabId] || [],
    };
    const normalized = savePersistedSectionOrders(updated);
    sectionOrderMapRef.current = normalized;
    setSectionOrderMap(normalized);
    sectionOrderSaver.flush(normalized);
  }, [sectionOrderSaver]);

  const handleSectionInteract = React.useCallback((sectionId) => {
    if (!sectionId) return;
    const ownerTab = findTabForSectionId(sectionId);
    if (ownerTab) {
      recordLastEditedLocation(ownerTab, sectionId);
    }
  }, [recordLastEditedLocation]);

  const handleSectionChange = React.useCallback((nextTab, targetSectionId = null) => {
    setSection(nextTab);
    if (targetSectionId) {
      setOpenSectionId(targetSectionId);
      if (typeof document !== 'undefined' && typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame(() => {
          document.getElementById(targetSectionId)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
        });
      }
    }
    if (EDITOR_TABS.has(nextTab)) {
      const activeForTab = targetSectionId || (
        findTabForSectionId(openSectionIdRef.current) === nextTab ? openSectionIdRef.current : null
      );
      recordLastEditedLocation(nextTab, activeForTab);
    }
  }, [recordLastEditedLocation]);

  const navigateToLastEdited = React.useCallback((fallbackTab = 'summary') => {
    const loc = lastEditedLocationRef.current;
    if (loc?.tab && EDITOR_TABS.has(loc.tab)) {
      handleSectionChange(loc.tab, loc.sectionId || null);
      resetOuterScroll();
      return;
    }
    handleSectionChange(fallbackTab);
    resetOuterScroll();
  }, [handleSectionChange, resetOuterScroll]);

  const lastEditedLabel = useMemo(() => formatLastEditedLabel(lastEditedLocation), [lastEditedLocation]);

  const handleToggleSection = React.useCallback((sectionId) => {
    setOpenSectionId(prev => {
      const willOpen = prev !== sectionId;
      if (willOpen) {
        const ownerTab = findTabForSectionId(sectionId);
        if (ownerTab) recordLastEditedLocation(ownerTab, sectionId);
      }
      return willOpen ? sectionId : null;
    });
  }, [recordLastEditedLocation]);

  const orderSectionEntries = React.useCallback((tabId, sectionsMap, listClassName = 'flex flex-col gap-3') => (
    <DraggableSectionList
      tabId={tabId}
      order={sectionOrderMap[tabId]}
      sectionsMap={sectionsMap}
      onReorder={handleReorderTabSections}
      onReset={handleResetTabSections}
      className={listClassName}
      getSectionProps={(id) => ({
        onToggle: () => handleToggleSection(id),
        onInteract: () => handleSectionInteract(id),
      })}
    />
  ), [sectionOrderMap, handleReorderTabSections, handleResetTabSections, handleToggleSection, handleSectionInteract]);

  const openFullSection = React.useCallback((tabId, collapsibleId = null) => {
    handleSectionChange(tabId, collapsibleId);
    resetOuterScroll();
  }, [handleSectionChange, resetOuterScroll]);

  // Canonical list of staged variants across base & variant-editing views
  const activeVariants = useMemo(() => {
    if (editingVariantIdx !== null && baseConfigBackup) {
      return Array.isArray(baseConfigBackup.strategy_variants) ? baseConfigBackup.strategy_variants : [];
    }
    return Array.isArray(cfg.strategy_variants) ? cfg.strategy_variants : [];
  }, [editingVariantIdx, baseConfigBackup, cfg.strategy_variants]);

  const persistDraft = React.useCallback((nextCfg, nextLoadedName) => {
    if (isEdit || typeof sessionStorage === 'undefined' || suppressDraftSaveRef.current) return;
    try {
      sessionStorage.setItem(engineStorageKey('config_draft'), JSON.stringify(nextCfg));
      if (nextLoadedName) {
        sessionStorage.setItem(engineStorageKey('loaded_preset_name'), nextLoadedName);
      } else {
        sessionStorage.removeItem(engineStorageKey('loaded_preset_name'));
      }
    } catch (e) {
      console.error('[ConfigModal] Failed to persist draft:', e);
    }
  }, [isEdit]);

  // Auto-focus container on mount for accessible keyboard navigation
  useEffect(() => {
    modalRef.current?.focus();
  }, []);

  // Dismiss modal on Escape key globally, avoiding conflicts with active inputs
  useEffect(() => {
    const handleGlobalKeyDown = (e) => {
      if (e.key === 'Escape') {
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [onClose]);


  const otherEngineSnapshot = useMemo(() => {
    if (!dualEngineEnabled || !selectedEngine) return null;
    const otherMode = selectedEngine === 'live' ? 'paper' : 'live';
    return getEngineSnapshotData(otherMode);
  }, [selectedEngine, sessionActive, presets]);

  const sessionRecency = useMemo(() => {
    const activeNames = new Set();
    const lastUsedTsByName = new Map();
    const sessions = Array.isArray(sessionList) ? sessionList : [];
    for (const s of sessions) {
      if (!s) continue;
      const baseLabel = s.strategyLabel || s.config?.strategy_label;
      const ts = Math.max(
        Number(s.startTimeMs) || 0,
        s.endTime ? (new Date(s.endTime).getTime() || 0) : 0,
        s.startTime ? (new Date(s.startTime).getTime() || 0) : 0,
      );
      const isRunning = s.status === 'active' || Boolean(sessionActive && strategyId && s.id === strategyId);
      const variantLabels = Array.isArray(s.config?.strategy_variants)
        ? s.config.strategy_variants.map(v => v?.strategy_label).filter(Boolean)
        : [];
      for (const lbl of [baseLabel, ...variantLabels]) {
        if (!lbl) continue;
        if (isRunning) activeNames.add(lbl);
        if (ts > (lastUsedTsByName.get(lbl) || 0)) {
          lastUsedTsByName.set(lbl, ts);
        }
      }
    }
    if (sessionActive && liveSessionConfig) {
      const liveBase = String(liveSessionConfig.strategy_label || '').trim();
      if (liveBase) activeNames.add(liveBase);
      if (Array.isArray(liveSessionConfig.strategy_variants)) {
        for (const v of liveSessionConfig.strategy_variants) {
          const lbl = String(v?.strategy_label || '').trim();
          if (lbl) activeNames.add(lbl);
        }
      }
    }
    if (otherEngineSnapshot?.sessionActive && otherEngineSnapshot.config) {
      const otherBase = String(otherEngineSnapshot.config.strategy_label || '').trim();
      if (otherBase) activeNames.add(otherBase);
      if (Array.isArray(otherEngineSnapshot.config.strategy_variants)) {
        for (const v of otherEngineSnapshot.config.strategy_variants) {
          const lbl = String(v?.strategy_label || '').trim();
          if (lbl) activeNames.add(lbl);
        }
      }
    }
    return { activeNames, lastUsedTsByName };
  }, [sessionList, sessionActive, strategyId, liveSessionConfig, otherEngineSnapshot]);

  const activeBasePresetName = useMemo(() => {
    // A saved preset name is library metadata, not the draft's identity.
    // Never treat the currently edited variant as the root.
    const root = editingVariantIdx !== null ? (baseConfigBackup || baseConfig) : cfg;
    return String(root?.strategy_label || '').trim() || null;
  }, [editingVariantIdx, baseConfigBackup, baseConfig, cfg]);

  const presetRuntimeContext = useMemo(() => buildPresetRuntimeContext({
    sessionActive,
    sessionPaused,
    pausedStrategies,
    activeTrades,
    liveConfig: liveSessionConfig,
    selectedEngine,
    sessionList,
    strategyId,
    activeBasePresetName,
    activeVariants,
    otherEngineSnapshot,
  }), [sessionActive, sessionPaused, pausedStrategies, activeTrades, liveSessionConfig, selectedEngine, sessionList, strategyId, activeBasePresetName, activeVariants, otherEngineSnapshot]);

  const runtimeStatusByName = useMemo(() => {
    const map = new Map();
    if (Array.isArray(presets)) {
      for (const p of presets) {
        if (p?.name) {
          map.set(p.name, resolvePresetRuntimeStatus(p, presetRuntimeContext));
        }
      }
    }
    if (activeBasePresetName && !map.has(activeBasePresetName)) {
      map.set(activeBasePresetName, resolvePresetRuntimeStatus(activeBasePresetName, presetRuntimeContext));
    }
    for (const v of activeVariants) {
      if (v?.strategy_label && !map.has(v.strategy_label)) {
        map.set(v.strategy_label, resolvePresetRuntimeStatus(v.strategy_label, presetRuntimeContext));
      }
    }
    return map;
  }, [presets, activeBasePresetName, activeVariants, presetRuntimeContext]);

  const presetRuntimeSummary = useMemo(() => {
    let runningCount = 0;
    let pausedCount = 0;
    if (sessionActive && liveSessionConfig) {
      const liveNames = [];
      const baseLbl = String(liveSessionConfig.strategy_label || '').trim();
      if (baseLbl) liveNames.push(baseLbl);
      if (Array.isArray(liveSessionConfig.strategy_variants)) {
        for (const v of liveSessionConfig.strategy_variants) {
          const lbl = String(v?.strategy_label || '').trim();
          if (lbl && !liveNames.includes(lbl)) liveNames.push(lbl);
        }
      }
      for (const lbl of liveNames) {
        const st = runtimeStatusByName.get(lbl) || resolvePresetRuntimeStatus(lbl, presetRuntimeContext);
        if (st.runtimeState === 'running') runningCount++;
        else if (st.runtimeState === 'paused' || st.runtimeState === 'session_paused') pausedCount++;
      }
    }

    let removableVariantsCount = 0;
    let protectedVariantsCount = 0;
    for (const v of activeVariants) {
      const lbl = v?.strategy_label;
      const st = lbl ? (runtimeStatusByName.get(lbl) || resolvePresetRuntimeStatus(lbl, presetRuntimeContext)) : null;
      if (st && !st.canRemoveVariant) protectedVariantsCount++;
      else removableVariantsCount++;
    }

    return {
      sessionActive: Boolean(sessionActive),
      sessionPaused: Boolean(sessionActive && sessionPaused),
      runningCount,
      pausedCount,
      removableVariantsCount,
      protectedVariantsCount,
    };
  }, [sessionActive, sessionPaused, liveSessionConfig, activeVariants, runtimeStatusByName, presetRuntimeContext]);

  const presetPartition = useMemo(() => {
    return filterAndGroupPresets(presets, {
      search: presetSearch,
      modeFilter: presetTabFilter,
      usageFilter: presetUsageFilter,
      scopeFilter: presetScopeFilter,
      timeframeFilter: presetTimeframeFilter,
      sideFilter: presetSideFilter,
      backtestFilter: presetBacktestFilter,
      sortBy: presetSortBy,
      activeBasePresetName,
      activeVariants,
      sessionRecency,
      recentlyUsedNames,
      recentlyAddedNames,
      addedTsByName,
      runtimeStatusByName,
    });
  }, [
    presets,
    presetSearch,
    presetTabFilter,
    presetUsageFilter,
    presetScopeFilter,
    presetTimeframeFilter,
    presetSideFilter,
    presetBacktestFilter,
    presetSortBy,
    activeBasePresetName,
    activeVariants,
    sessionRecency,
    recentlyUsedNames,
    recentlyAddedNames,
    addedTsByName,
    runtimeStatusByName,
  ]);

  const filteredPresets = presetPartition.items;

  const allVisibleSelected = useMemo(() => {
    if (!Array.isArray(filteredPresets) || filteredPresets.length === 0) return false;
    return filteredPresets.every((p) => p?.name && selectedPresetNames.has(p.name));
  }, [filteredPresets, selectedPresetNames]);

  const selectedDeletionStats = useMemo(() => {
    const { deletable, blocked } = partitionSelectedPresetsForDeletion(selectedPresetNames, runtimeStatusByName);
    return {
      deletableCount: deletable.length,
      blockedCount: blocked.length,
      deletableNames: deletable,
      blockedItems: blocked,
    };
  }, [selectedPresetNames, runtimeStatusByName]);

  useEffect(() => {
    if (!Array.isArray(presets) || selectedPresetNames.size === 0) return;
    const validNames = new Set(presets.map((p) => p?.name).filter(Boolean));
    let hasStale = false;
    for (const name of selectedPresetNames) {
      if (!validNames.has(name)) {
        hasStale = true;
        break;
      }
    }
    if (hasStale) {
      setSelectedPresetNames((prev) => new Set(Array.from(prev).filter((n) => validNames.has(n))));
    }
  }, [presets, selectedPresetNames]);


  // Persist uncommitted New Session drafts with short debounce so closing right after edits never loses state
  useEffect(() => {
    if (isEdit || editingVariantIdx !== null || suppressDraftSaveRef.current) return;
    if (!isDirty && !hasPendingSessionChanges && !loadedPresetName) return;
    const timer = setTimeout(() => {
      persistDraft(cfg, loadedPresetName);
    }, 200);
    return () => clearTimeout(timer);
  }, [cfg, loadedPresetName, isDirty, hasPendingSessionChanges, isEdit, editingVariantIdx, persistDraft]);

  const getValidationErrors = React.useCallback((c) => {
    const errs = {}; if (!c.scan_interval) errs.scan_interval = 'Required'; if (c.scan_lookback < 1) errs.scan_lookback = 'Min 1';
    if (!Number.isFinite(Number(c.slippage_warning_threshold)) || Number(c.slippage_warning_threshold) < 0 || Number(c.slippage_warning_threshold) > 100) {
      errs.slippage_warning_threshold = 'Saved value is invalid. Enter a warning percentage between 0 and 100.';
    }
    if (c.max_fee_drag_pct !== undefined && c.max_fee_drag_pct !== null && c.max_fee_drag_pct !== '' && (!Number.isFinite(Number(c.max_fee_drag_pct)) || Number(c.max_fee_drag_pct) < 0 || Number(c.max_fee_drag_pct) > 50)) {
      errs.max_fee_drag_pct = 'Must be between 0 (disabled) and 50%';
    }
    if (c.scan_mode === 'active_window' && (!c.scan_window_duration_sec || !c.scan_check_interval_sec)) errs.scan_mode = 'Params missing';

    // DEPLOY-05: Harden validation against missing API keys for chosen trading mode
    const mode = c.trading_mode || (c.paper_mode ? 'paper' : 'live');
    if (mode === 'testnet' && !testnetConfigured) {
      errs.trading_mode = 'Testnet API keys required';
    } else if (mode === 'live' && !liveConfigured) {
      errs.trading_mode = 'Live API keys required';
    }

    if (c.risk_pct_per_trade > c.max_total_risk_pct) {
      errs.risk_pct_per_trade = 'Exceeds max total risk'
    }

    if (!c.max_open_trades || c.max_open_trades < 1) {
      errs.max_open_trades = 'Min 1';
    }

    if (c.sl_distance_pct <= 0) {
      errs.sl_distance_pct = 'Must be > 0';
    }

    if (c.risk_pct_per_trade > 4) {
      errs.risk_pct_per_trade_warn = 'Aggressive (>4%)'
    }

    if (c.release_risk_on_est_pnl_be) {
      const releaseMode = c.release_risk_est_pnl_mode === 'rr' ? 'rr' : 'usdt';
      const thresholdKey = releaseMode === 'rr' ? 'release_risk_est_pnl_min_rr' : 'release_risk_est_pnl_min_usdt';
      const minEstVal = c[thresholdKey];
      const limit = releaseMode === 'rr' ? 1000 : 100000;
      if (minEstVal !== undefined && minEstVal !== null && minEstVal !== '' && (!Number.isFinite(Number(minEstVal)) || Number(minEstVal) < -limit || Number(minEstVal) > limit)) {
        errs[thresholdKey] = releaseMode === 'rr' ? 'Invalid R:R' : 'Invalid USDT';
      }
    }

    const resolvedRiskMode = c.risk_scaling_mode || (c.martingale_enabled ? 'martingale' : 'fixed');
    if (resolvedRiskMode === 'martingale') {
      if (c.martingale_multiplier < 1 || c.martingale_multiplier > 10) errs.martingale_multiplier = 'Must be 1-10';
      if (c.martingale_reset_threshold_pct < CONFIG_LIMITS.RISK_PER_TRADE_MIN || c.martingale_reset_threshold_pct > CONFIG_LIMITS.RISK_PER_TRADE_MAX) errs.martingale_reset_threshold_pct = `Must be ${CONFIG_LIMITS.RISK_PER_TRADE_MIN}-${CONFIG_LIMITS.RISK_PER_TRADE_MAX}`;
      if (c.martingale_max_steps < 1 || c.martingale_max_steps > 20) errs.martingale_max_steps = 'Must be 1-20';
    } else if (resolvedRiskMode === 'anti_martingale') {
      if (c.anti_martingale_multiplier != null && (c.anti_martingale_multiplier < 1.05 || c.anti_martingale_multiplier > 3)) errs.anti_martingale_multiplier = 'Must be 1.05-3';
      if (c.anti_martingale_max_steps != null && (c.anti_martingale_max_steps < 1 || c.anti_martingale_max_steps > 10)) errs.anti_martingale_max_steps = 'Must be 1-10';
      if (c.anti_martingale_max_risk_pct != null && (c.anti_martingale_max_risk_pct < CONFIG_LIMITS.RISK_PER_TRADE_MIN || c.anti_martingale_max_risk_pct > 20)) errs.anti_martingale_max_risk_pct = `Must be ${CONFIG_LIMITS.RISK_PER_TRADE_MIN}-20`;
    } else if (resolvedRiskMode === 'cold_throttle') {
      if (c.cold_throttle_step_factor != null && (c.cold_throttle_step_factor < 0.3 || c.cold_throttle_step_factor > 0.95)) errs.cold_throttle_step_factor = 'Must be 0.3-0.95';
      if (c.cold_throttle_min_multiplier != null && (c.cold_throttle_min_multiplier < 0.1 || c.cold_throttle_min_multiplier > 0.95)) errs.cold_throttle_min_multiplier = 'Must be 0.1-0.95';
      if (c.cold_throttle_recovery_wins != null && (c.cold_throttle_recovery_wins < 1 || c.cold_throttle_recovery_wins > 5)) errs.cold_throttle_recovery_wins = 'Must be 1-5';
    } else if (resolvedRiskMode === 'regime_scaler') {
      if (c.regime_window_trades != null && (c.regime_window_trades < 5 || c.regime_window_trades > 100)) errs.regime_window_trades = 'Must be 5-100';
      if (c.regime_pf_boost_threshold != null && (c.regime_pf_boost_threshold < 1.0 || c.regime_pf_boost_threshold > 5.0)) errs.regime_pf_boost_threshold = 'Must be 1.0-5.0';
      if (c.regime_pf_cut_threshold != null && (c.regime_pf_cut_threshold < 0.2 || c.regime_pf_cut_threshold > 2.0)) errs.regime_pf_cut_threshold = 'Must be 0.2-2.0';
      if (c.regime_boost_multiplier != null && (c.regime_boost_multiplier < 1.0 || c.regime_boost_multiplier > 3.0)) errs.regime_boost_multiplier = 'Must be 1.0-3.0';
      if (c.regime_throttle_multiplier != null && (c.regime_throttle_multiplier < 0.1 || c.regime_throttle_multiplier > 1.0)) errs.regime_throttle_multiplier = 'Must be 0.1-1.0';
      if (c.regime_max_risk_pct != null && (c.regime_max_risk_pct < CONFIG_LIMITS.RISK_PER_TRADE_MIN || c.regime_max_risk_pct > 20)) errs.regime_max_risk_pct = `Must be ${CONFIG_LIMITS.RISK_PER_TRADE_MIN}-20`;
    } else if (resolvedRiskMode === 'auto_edge') {
      if (c.regime_window_trades != null && (c.regime_window_trades < 5 || c.regime_window_trades > 100)) errs.regime_window_trades = 'Must be 5-100';
      if (c.regime_pf_boost_threshold != null && (c.regime_pf_boost_threshold < 1.0 || c.regime_pf_boost_threshold > 5.0)) errs.regime_pf_boost_threshold = 'Must be 1.0-5.0';
      if (c.regime_pf_cut_threshold != null && (c.regime_pf_cut_threshold < 0.2 || c.regime_pf_cut_threshold > 2.0)) errs.regime_pf_cut_threshold = 'Must be 0.2-2.0';
      if (c.regime_boost_multiplier != null && (c.regime_boost_multiplier < 1.0 || c.regime_boost_multiplier > 3.0)) errs.regime_boost_multiplier = 'Must be 1.0-3.0';
      if (c.anti_martingale_multiplier != null && (c.anti_martingale_multiplier < 1.05 || c.anti_martingale_multiplier > 3)) errs.anti_martingale_multiplier = 'Must be 1.05-3';
      if (c.anti_martingale_max_steps != null && (c.anti_martingale_max_steps < 1 || c.anti_martingale_max_steps > 10)) errs.anti_martingale_max_steps = 'Must be 1-10';
      if (c.anti_martingale_max_risk_pct != null && (c.anti_martingale_max_risk_pct < CONFIG_LIMITS.RISK_PER_TRADE_MIN || c.anti_martingale_max_risk_pct > 20)) errs.anti_martingale_max_risk_pct = `Must be ${CONFIG_LIMITS.RISK_PER_TRADE_MIN}-20`;
      if (c.cold_throttle_step_factor != null && (c.cold_throttle_step_factor < 0.3 || c.cold_throttle_step_factor > 0.95)) errs.cold_throttle_step_factor = 'Must be 0.3-0.95';
      if (c.cold_throttle_min_multiplier != null && (c.cold_throttle_min_multiplier < 0.1 || c.cold_throttle_min_multiplier > 0.95)) errs.cold_throttle_min_multiplier = 'Must be 0.1-0.95';
      if (c.cold_throttle_recovery_wins != null && (c.cold_throttle_recovery_wins < 1 || c.cold_throttle_recovery_wins > 5)) errs.cold_throttle_recovery_wins = 'Must be 1-5';
      if (c.kelly_fraction != null && (c.kelly_fraction < 0.05 || c.kelly_fraction > 1.0)) errs.kelly_fraction = 'Must be 0.05-1.0';
    } else if (resolvedRiskMode === 'fractional_kelly') {
      if (c.kelly_fraction != null && (c.kelly_fraction < 0.05 || c.kelly_fraction > 1.0)) errs.kelly_fraction = 'Must be 0.05-1.0';
      if (c.kelly_window_trades != null && (c.kelly_window_trades < 10 || c.kelly_window_trades > 200)) errs.kelly_window_trades = 'Must be 10-200';
      if (c.kelly_min_risk_pct != null && (c.kelly_min_risk_pct < 0.05 || c.kelly_min_risk_pct > 5.0)) errs.kelly_min_risk_pct = 'Must be 0.05-5.0';
      if (c.kelly_max_risk_pct != null && (c.kelly_max_risk_pct < 0.5 || c.kelly_max_risk_pct > 20.0)) errs.kelly_max_risk_pct = 'Must be 0.5-20.0';
    }

    if (c.sl_distance_pct > 5) {
      errs.sl_distance_pct_warn = 'Aggressive (>5%)'
    }

    const totalWeight = Number(c.scanner_weights_momentum || 0) + Number(c.scanner_weights_volatility || 0) + Number(c.scanner_weights_trend || 0);
    if (Math.abs(totalWeight - 100) > 0.1) {
       errs.scanner_weights_momentum = 'Sum must be 100%';
    }
    if (c.scanner_signal_depth < 1) errs.scanner_signal_depth = 'Min 1';

    setErrors(errs);
    return errs;
  }, [testnetConfigured, liveConfigured]);

  const validate = React.useCallback((c) => {
    const errs = getValidationErrors(c);
    return Object.keys(errs).filter(k => !k.endsWith('_warn')).length === 0;
  }, [getValidationErrors]);

  const getSectionErrorInfo = React.useCallback((sectionId) => {
    let errorCount = 0;
    for (const key of Object.keys(errors)) {
      if (key.endsWith('_warn')) continue;
      if (SECTION_ERROR_MAP[key] === sectionId) {
        errorCount += 1;
      }
    }
    return { hasError: errorCount > 0, errorCount };
  }, [errors]);

  const generatedPresetName = useMemo(() => {
    if (loadedPresetName && typeof loadedPresetName === 'string' && loadedPresetName.trim()) {
      return loadedPresetName.trim();
    }
    return generateSmartStrategyName(cfg, {
      maxLen: STRATEGY_NAME_CHAR_LIMITS.STANDARD,
      style: 'standard',
    });
  }, [cfg, loadedPresetName]);

  useEffect(() => {
    if (!presetsSyncedRef.current) return;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(engineStorageKey('cached_presets_list'), JSON.stringify(presets));
      }
    } catch {
      // Ignore quota/storage errors in restricted environments
    }
  }, [presets]);

  const fetchPresets = React.useCallback(async () => {
    if (presetsFetchAbortRef.current) {
      presetsFetchAbortRef.current.abort();
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    presetsFetchAbortRef.current = controller;

    setPresetsLoading(true);
    setPresetsLoadError(null);

    const isTransientError = (err) => {
      if (!err || err.isNonJson) return false;
      const code = err.code || '';
      const msg = String(err.message || '').toLowerCase();
      return (
        code === 'ECONNABORTED' ||
        code === 'ETIMEDOUT' ||
        code === 'ERR_NETWORK' ||
        msg.includes('timeout') ||
        msg.includes('network error') ||
        (err.response?.status >= 502 && err.response?.status <= 504)
      );
    };

    const requestWithRetry = async () => {
      try {
        return await presetsAPI.list({
          signal: controller?.signal,
          _suppressGlobalApiError: true,
        });
      } catch (firstErr) {
        if (controller?.signal?.aborted || firstErr?.code === 'ERR_CANCELED' || firstErr?.name === 'CanceledError') {
          throw firstErr;
        }
        if (!isTransientError(firstErr)) {
          throw firstErr;
        }
        await new Promise((resolve) => setTimeout(resolve, 700));
        if (controller?.signal?.aborted) {
          throw firstErr;
        }
        return await presetsAPI.list({
          signal: controller?.signal,
          timeout: 25000,
        });
      }
    };

    try {
      console.log('[ConfigModal] Loading presets...');
      const res = await requestWithRetry();
      if (controller?.signal?.aborted) return;
      let rawData = res?.data;
      if (rawData && !Array.isArray(rawData)) {
        if (Array.isArray(rawData.presets)) {
          rawData = rawData.presets;
        } else if (Array.isArray(rawData.data)) {
          rawData = rawData.data;
        }
      }
      if (Array.isArray(rawData)) {
        const validPresets = rawData.filter(p => p && typeof p === 'object' && typeof p.name === 'string');
        presetsSyncedRef.current = true;
        setPresets(validPresets);
        setPresetsLoadError(null);
        if (isEdit && initialEditingVariantIndex === null && initialConfig?.strategy_label) {
          const matching = validPresets.find(p => p.name === initialConfig.strategy_label);
          if (matching) {
            setLoadedPresetName(prev => prev || matching.name);
          }
        }
        console.log(`[ConfigModal] Loaded ${validPresets.length} presets.`);
      } else {
        const msg = typeof res?.data === 'string' && (res.data.includes('<!DOCTYPE') || res.data.includes('<html'))
          ? 'Presets request returned HTML (non-JSON). Reverse proxy or backend route /presets may not be routed correctly.'
          : 'Presets response was invalid or not a JSON array.';
        console.warn('[ConfigModal]', msg, res?.data);
        setPresetsLoadError(msg);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('system-api-error', {
            detail: {
              type: 'non-json',
              url: '/presets',
              message: msg,
            }
          }));
        }
      }
    } catch (e) {
      if (controller?.signal?.aborted || e?.code === 'ERR_CANCELED' || e?.name === 'CanceledError') {
        return;
      }
      console.error('[ConfigModal] Error loading presets:', e);
      const isHtml = e.isNonJson || (e.response && typeof e.response.data === 'string' && (e.response.data.includes('<!DOCTYPE') || e.response.data.includes('<html')));
      const msg = isHtml
        ? 'Presets endpoint /presets returned non-JSON (HTML response). Check backend connectivity.'
        : (e.message || 'Failed to load strategy presets.');
      setPresetsLoadError(msg);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('system-api-error', {
          detail: {
            type: isHtml ? 'non-json' : 'network-error',
            url: '/presets',
            status: e.response?.status,
            message: msg,
          }
        }));
      }
      if (addAlert) {
        addAlert({ level: 'error', title: 'Load Failed', message: msg });
      }
    } finally {
      if (!controller?.signal?.aborted) {
        setPresetsLoading(false);
      }
    }
  }, [addAlert]);

  useEffect(() => {
    fetchPresets();
    return () => {
      if (presetsFetchAbortRef.current) {
        presetsFetchAbortRef.current.abort();
      }
    };
  }, [fetchPresets]);

  // Check API key configuration for testnet and live modes
  useEffect(() => {
    const checkConfig = async () => {
      try {
        const res = await settingsAPI.getKeys()
        const tn = !!res.data.testnet_api_key
        const ln = !!res.data.api_key
        setTestnetConfigured(tn)
        setLiveConfigured(ln)
      } catch (e) {
        console.log('[ConfigModal] Error checking keys:', e.message)
        setTestnetConfigured(false)
        setLiveConfigured(false)
      }
    }
    checkConfig()
  }, [])

  // Fetch lifetime analytics for the current mode
  useEffect(() => {
    if (fetchLifetimeAnalytics) {
      const mode = cfg.trading_mode || (cfg.paper_mode ? 'paper' : 'live');
      fetchLifetimeAnalytics(mode);
    }
  }, [fetchLifetimeAnalytics, cfg.trading_mode, cfg.paper_mode]);

  const identityLocked = sessionActive && (editingVariantIdx === null ||
    presetRuntimeContext.liveVariantLabels.has(activeVariants[editingVariantIdx]?.strategy_label));

  const setField = React.useCallback((key, value) => {
    if (key === 'strategy_label' && identityLocked) return;
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    if (EDITOR_TABS.has(currentSectionRef.current)) {
      recordLastEditedLocation(currentSectionRef.current, openSectionIdRef.current);
    }
    setCfg(prev => {
      const next = { ...prev, [key]: value };
      // BOLT: Floating-point precision guard for weights to prevent intermittent sum warnings
      if (key.startsWith('scanner_weights_')) {
        const w1 = Number(next.scanner_weights_momentum || 0);
        const w2 = Number(next.scanner_weights_volatility || 0);
        const w3 = Number(next.scanner_weights_trend || 0);
        const total = w1 + w2 + w3;
        if (Math.abs(total - 100) < 0.01 && total !== 100) {
           // Auto-adjust trend weight to hit exactly 100 if we are within 0.01 tolerance
           next.scanner_weights_trend = Number((100 - w1 - w2).toFixed(2));
        }
      }
      return next;
    });
  }, [identityLocked, recordLastEditedLocation]);

  const handleToggleRequiredEntry = React.useCallback((sigKey) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    if (EDITOR_TABS.has(currentSectionRef.current)) {
      recordLastEditedLocation(currentSectionRef.current, openSectionIdRef.current || 'strategy_entry');
    }
    setCfg(prev => {
      const currentReq = Array.isArray(prev.required_signals) ? prev.required_signals : [];
      const isReq = currentReq.includes(sigKey);
      const nextReq = isReq ? currentReq.filter(s => s !== sigKey) : [...currentReq, sigKey];
      return { ...prev, required_signals: nextReq };
    });
  }, [recordLastEditedLocation]);

  const handleToggleRequiredExit = React.useCallback((sigKey) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    if (EDITOR_TABS.has(currentSectionRef.current)) {
      recordLastEditedLocation(currentSectionRef.current, openSectionIdRef.current || 'strategy_exit');
    }
    setCfg(prev => {
      const currentReq = Array.isArray(prev.required_exit_signals) ? prev.required_exit_signals : [];
      const isReq = currentReq.includes(sigKey);
      const nextReq = isReq ? currentReq.filter(s => s !== sigKey) : [...currentReq, sigKey];
      return { ...prev, required_exit_signals: nextReq };
    });
  }, [recordLastEditedLocation]);

  const handleToggleExitSignal = React.useCallback((baseKey, active) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    setCfg(prev => {
      const next = { ...prev };
      const currentExitSignals = Array.isArray(prev.exit_signals) ? prev.exit_signals : [];

      if (active) {
        // Toggling OFF: remove base signal AND all its chained layers
        next.exit_signals = currentExitSignals.filter(sig => sig !== baseKey && !isSignalLayer(sig, baseKey));

        // Clean up delays, actions, and timeframes
        const nextDelays = { ...(prev.exit_signal_delays || {}) };
        const nextActions = { ...(prev.exit_signal_actions || {}) };
        const nextTimeframes = { ...(prev.signal_timeframes || {}) };

        delete nextDelays[baseKey];
        delete nextActions[baseKey];
        delete nextTimeframes[baseKey];

        Object.keys(nextDelays).forEach(k => {
          if (isSignalLayer(k, baseKey)) delete nextDelays[k];
        });
        Object.keys(nextActions).forEach(k => {
          if (isSignalLayer(k, baseKey)) delete nextActions[k];
        });
        Object.keys(nextTimeframes).forEach(k => {
          if (isSignalLayer(k, baseKey)) delete nextTimeframes[k];
        });

        next.exit_signal_delays = nextDelays;
        next.exit_signal_actions = nextActions;
        next.signal_timeframes = nextTimeframes;
      } else {
        // Toggling ON: add base signal
        next.exit_signals = [...currentExitSignals, baseKey];

        // Initialize base signal delay, action, timeframe, and schema defaults
        next.exit_signal_delays = { ...(prev.exit_signal_delays || {}), [baseKey]: 0 };
        next.exit_signal_actions = { ...(prev.exit_signal_actions || {}), [baseKey]: 'close' };
        next.signal_timeframes = { ...(prev.signal_timeframes || {}), [baseKey]: 'default' };

        const schema = getSignalParamsSchema(baseKey, baseKey, (prev.enabled_signals || []).includes(baseKey), true);
        schema.forEach(field => {
          if (next[field.key] === undefined) {
            next[field.key] = field.defaultValue;
          }
        });
      }
      return next;
    });
  }, []);

  const handleAddLayer = React.useCallback((baseKey) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    setCfg(prev => {
      const currentExitSignals = Array.isArray(prev.exit_signals) ? prev.exit_signals : [];
      let suffixNum = 2;
      while (currentExitSignals.includes(`${baseKey}_${suffixNum}`)) {
        suffixNum++;
      }
      const newLayerKey = `${baseKey}_${suffixNum}`;

      const next = {
        ...prev,
        exit_signals: [...currentExitSignals, newLayerKey],
        exit_signal_delays: { ...(prev.exit_signal_delays || {}), [newLayerKey]: 0 },
        exit_signal_actions: { ...(prev.exit_signal_actions || {}), [newLayerKey]: 'close' },
        signal_timeframes: { ...(prev.signal_timeframes || {}), [newLayerKey]: 'default' }
      };

      const schema = getSignalParamsSchema(newLayerKey, baseKey, (prev.enabled_signals || []).includes(newLayerKey), true);
      schema.forEach(field => {
        if (next[field.key] === undefined) {
          next[field.key] = field.defaultValue;
        }
      });

      return next;
    });
  }, []);

  const handleRemoveLayer = React.useCallback((layerKey) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    setCfg(prev => {
      const nextDelays = { ...(prev.exit_signal_delays || {}) };
      delete nextDelays[layerKey];

      const nextActions = { ...(prev.exit_signal_actions || {}) };
      delete nextActions[layerKey];

      const nextTimeframes = { ...(prev.signal_timeframes || {}) };
      delete nextTimeframes[layerKey];

      return {
        ...prev,
        exit_signals: (Array.isArray(prev.exit_signals) ? prev.exit_signals : []).filter(sig => sig !== layerKey),
        exit_signal_delays: nextDelays,
        exit_signal_actions: nextActions,
        signal_timeframes: nextTimeframes
      };
    });
  }, []);

  const handleUpdateLayer = React.useCallback((layerKey, field, value) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    setCfg(prev => {
      const next = { ...prev };
      if (field === 'timeframe') {
        const nextTimeframes = { ...(prev.signal_timeframes || {}) };
        if (value === 'default') {
          nextTimeframes[layerKey] = 'default';
        } else {
          nextTimeframes[layerKey] = value;
        }
        next.signal_timeframes = nextTimeframes;
      } else if (field === 'delay') {
        next.exit_signal_delays = { ...(prev.exit_signal_delays || {}), [layerKey]: value };
      } else if (field === 'action') {
        next.exit_signal_actions = { ...(prev.exit_signal_actions || {}), [layerKey]: value };
      }
      return next;
    });
  }, []);

  const handleToggleEntrySignal = React.useCallback((baseKey, active) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    setCfg(prev => toggleEntrySignalWithExclusivity(prev, baseKey, active, { getSignalParamsSchema }));
  }, []);

  const handleTrimExclusiveGroup = React.useCallback((groupId, keepBaseKey = null) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    setCfg(prev => trimExclusiveGroupToSingle(prev, groupId, keepBaseKey));
  }, []);

  const handleAddEntryLayer = React.useCallback((baseKey) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    setCfg(prev => {
      const currentEntrySignals = Array.isArray(prev.enabled_signals) ? prev.enabled_signals : [];
      let suffixNum = 2;
      while (currentEntrySignals.includes(`${baseKey}_${suffixNum}`)) {
        suffixNum++;
      }
      const newLayerKey = `${baseKey}_${suffixNum}`;

      const next = {
        ...prev,
        enabled_signals: [...currentEntrySignals, newLayerKey],
        signal_timeframes: { ...(prev.signal_timeframes || {}), [newLayerKey]: 'default' }
      };

      const schema = getSignalParamsSchema(newLayerKey, baseKey, true, (prev.exit_signals || []).includes(newLayerKey));
      schema.forEach(field => {
        if (next[field.key] === undefined) {
          next[field.key] = field.defaultValue;
        }
      });

      return next;
    });
  }, []);

  const handleRemoveEntryLayer = React.useCallback((layerKey) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    setCfg(prev => {
      const nextTimeframes = { ...(prev.signal_timeframes || {}) };
      delete nextTimeframes[layerKey];

      return {
        ...prev,
        enabled_signals: (prev.enabled_signals || []).filter(sig => sig !== layerKey),
        signal_timeframes: nextTimeframes
      };
    });
  }, []);

  const handleUpdateEntryLayer = React.useCallback((layerKey, field, value) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    setCfg(prev => {
      const next = { ...prev };
      if (field === 'timeframe') {
        const nextTimeframes = { ...(prev.signal_timeframes || {}) };
        if (value === 'default') {
          nextTimeframes[layerKey] = 'default';
        } else {
          nextTimeframes[layerKey] = value;
        }
        next.signal_timeframes = nextTimeframes;
      }
      return next;
    });
  }, []);
  
  const resetToLastSaved = React.useCallback(() => {
    suppressDraftSaveRef.current = true;
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(engineStorageKey('config_draft'));
    }
    const restoredIdx = initialEditingVariantIndex ?? null;
    setEditingVariantIdx(restoredIdx);
    setBaseConfigBackup(restoredIdx !== null && baseConfig ? flattenConfig(baseConfig) : null);
    setCfg(flattenConfig(initialConfig));
    const restoredRootLabel = (restoredIdx !== null ? baseConfig : initialConfig)?.strategy_label;
    setLoadedPresetName(presets.some(p => p.name === restoredRootLabel) ? restoredRootLabel : null);
    hasUserLocalOverrideRef.current = false;
    setHasPendingSessionChanges(false);
    setIsDirty(false);
    setErrors({});
  }, [initialConfig, initialEditingVariantIndex, baseConfig, presets]);
  
  const handleModeSelect = React.useCallback((mode) => {
    setModeWarning(null)
    if (mode === 'testnet' && !testnetConfigured) {
      setModeWarning('Testnet API keys not configured. Please add them in Settings first.')
      return
    }
    if (mode === 'live' && !liveConfigured) {
      setModeWarning('Live API keys not configured. Please add them in Settings first.')
      return
    }
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    setCfg(prev => {
      const next = {
        ...prev,
        trading_mode: mode,
        paper_mode: mode === 'paper'
      }
      validate(next)
      return next
    })
  }, [testnetConfigured, liveConfigured, validate]);

  const buildConfigToSave = React.useCallback(() => {
    // If currently editing a variant, merge variant into baseConfigBackup to preserve base strategy
    if (editingVariantIdx !== null && baseConfigBackup) {
      const base = { ...baseConfigBackup };
      const variants = [...(base.strategy_variants || [])];
      const sanitizedVariant = coerceAndSanitizeConfig(cfg, true);
      delete sanitizedVariant.strategy_variants;
      const vLabel = cfg.strategy_label || `Variant ${editingVariantIdx + 1}`;
      sanitizedVariant.strategy_label = vLabel;
      if (editingVariantIdx >= 0 && editingVariantIdx < variants.length) {
        variants[editingVariantIdx] = sanitizedVariant;
      } else {
        variants.push(sanitizedVariant);
      }
      base.strategy_variants = variants;
      return coerceAndSanitizeConfig(base, false);
    }

    const rawLabel = (cfg.strategy_label && cfg.strategy_label.trim())
      ? cfg.strategy_label.trim()
      : (presetName || loadedPresetName || generatedPresetName || initialConfig?.strategy_label || 'Base Strategy');
    const c = { ...cfg, strategy_label: rawLabel };
    delete c.__flattened;

    const activeSignalKeys = Array.from(new Set([
      ...(Array.isArray(c.enabled_signals) ? c.enabled_signals : []),
      ...(Array.isArray(c.exit_signals) ? c.exit_signals : []),
    ]));
    const activeSchemaParamNames = new Set();
    activeSignalKeys.forEach(sigKey => {
      const baseType = getBaseSignalType(sigKey);
      const isEntry = (c.enabled_signals || []).includes(sigKey);
      const isExit = (c.exit_signals || []).includes(sigKey);
      getSignalParamsSchema(sigKey, baseType, isEntry, isExit).forEach(f => {
        if (f?.key?.startsWith('signal_params_')) {
          activeSchemaParamNames.add(f.key.substring('signal_params_'.length));
        }
      });
    });
    const isOrphanedSchemaKey = (paramKey) => {
      if (activeSchemaParamNames.has(paramKey)) return false;
      const schemaRoots = [
        'ma_period', 'ema_period', 'entry_ema_period', 'exit_ema_period',
        'entry_ema_fast', 'entry_ema_slow', 'exit_ema_fast', 'exit_ema_slow',
        'ema_dual_', 'engulfing_', 'macd_', 'supertrend_', 'htf_breakout_', 'trigger_candle_exit_',
        'er_', 'noise_band_', 'adx_', 'chop_', 'ema_slope_', 'atr_pct_', 'rvol_', 'mp_', 'vwap_',
      ];
      return schemaRoots.some(prefix => paramKey === prefix || paramKey.startsWith(prefix));
    };

    // Dynamically reconstruct the signal_params map from any flat keys prefix-matched with signal_params_
    const sp = {};
    Object.keys(cfg).forEach(k => {
      if (k.startsWith('signal_params_') && k !== 'signal_params') {
        const paramKey = k.substring('signal_params_'.length);
        if (isOrphanedSchemaKey(paramKey)) return;
        const val = cfg[k];
        if (val !== undefined && val !== null && val !== '') {
          if (val === 'true' || val === true) {
            sp[paramKey] = true;
          } else if (val === 'false' || val === false) {
            sp[paramKey] = false;
          } else if (!Number.isNaN(Number(val)) && typeof val !== 'boolean') {
            sp[paramKey] = Number(val);
          } else {
            sp[paramKey] = val;
          }
        }
      }
    });
    c.signal_params = sp;

    // Synchronize duplicate top-level signal keys with signal_params so signal_params is the single source of truth
    const syncTopLevelKeys = [
      'htf_breakout_ref_timeframe', 'htf_breakout_trigger_timeframe', 'htf_breakout_mode',
      'htf_breakout_reference_level', 'htf_breakout_lookback', 'htf_breakout_buffer_pct', 'htf_breakout_max_expansion_pct',
      'engulfing_mode', 'engulfing_timing', 'engulfing_volume_confirm', 'engulfing_lookback',
      'engulfing_streak', 'engulfing_sequential', 'engulfing_require_opposite', 'engulfing_max_expansion_pct',
      'macd_pbc_trend_ema', 'macd_pbc_lookback', 'macd_pbc_max_continuation',
      'macd_div_mode', 'macd_div_min_score', 'macd_div_pivot_window',
      'trigger_candle_exit_n', 'trigger_candle_exit_offset_mode', 'trigger_candle_exit_mode',
      'trigger_candle_exit_timeframe', 'trigger_candle_exit_buffer_pct',
    ];
    syncTopLevelKeys.forEach(k => {
      if (sp[k] !== undefined && sp[k] !== null && sp[k] !== '') {
        c[k] = sp[k];
      }
    });

    // Ensure numeric values where expected
    const numericFields = [
      'risk_pct_per_trade', 'max_total_risk_pct', 'max_open_trades', 'total_sl_guard_usdt',
      'max_single_trade_risk_pct',
      'smart_watchlist_sensitivity',
      'trailing_stop_distance_pct',
      'trailing_stop_rr',
      'knife_trailing_distance_pct',
      'knife_auto_ratchet_be_rr',
      'knife_auto_ratchet_lock_rr',
      'anti_whipsaw_candle_delay',
      'anti_whipsaw_tf_delay_min',
      'scan_pct_threshold', 'scan_lookback', 'scan_min_volume_usdt', 'watchlist_size',
      'watchlist_offset', 'sl_distance_pct', 'sl_min_pct', 'sl_max_pct', 'trailing_guard_buffer_pct',
      'tp_ratio', 'max_trades_per_period', 'trades_period_min', 'max_trades_24h',
      'scanner_signal_depth',
      'engulfing_lookback', 'engulfing_streak', 'engulfing_max_expansion_pct',
      'htf_breakout_lookback', 'htf_breakout_buffer_pct', 'htf_breakout_max_expansion_pct',
      'macd_pbc_trend_ema', 'macd_pbc_lookback', 'macd_pbc_max_continuation',
      'macd_div_min_score', 'macd_div_pivot_window',
      'trigger_candle_exit_n', 'trigger_candle_exit_buffer_pct',
      'min_trade_interval_min', 'trades_jitter_pct', 'paper_starting_balance',
      'testnet_starting_balance', 'live_starting_balance', 'hot_loop_interval_ms',
      'main_loop_interval_ms', 'sl_lookback_period', 'sl_pct_limit',
      'max_open_trades_per_symbol', 'tod_min_winrate', 'leverage',
      'slippage_abort_threshold', 'max_fee_drag_pct', 'htf_ema_cross_count', 'htf_ema_fast_period',
      'htf_ema_slow_period', 'htf_ema_cross_max_boost', 'htf_ema_cross_rr_weight', 'htf_ema_cross_max_bars',
      'watchlist_max_symbols', 'watchlist_rotate_interval_min', 'watchlist_min_score', 'watchlist_htf_min_score',
      'switched_sl_distance_pct', 'peak_rr_switch_threshold', 'peak_rr_switch_count',
      'trailing_activation_rr', 'auto_scale_max_overshoot',
      'auto_adjust_max_trades_min', 'auto_adjust_max_trades_max', 'auto_adjust_max_trades_step',
      'release_risk_est_pnl_min_usdt',
      'release_risk_est_pnl_min_rr',
      'scan_window_duration_sec', 'scan_check_interval_sec',
      'martingale_multiplier', 'martingale_max_steps', 'martingale_reset_threshold_pct',
      'anti_martingale_multiplier', 'anti_martingale_max_steps', 'anti_martingale_max_risk_pct',
      'cold_throttle_step_factor', 'cold_throttle_min_multiplier', 'cold_throttle_recovery_wins',
      'regime_window_trades', 'regime_pf_boost_threshold', 'regime_pf_cut_threshold',
      'regime_wr_boost_pct', 'regime_boost_multiplier', 'regime_throttle_multiplier', 'regime_max_risk_pct',
      'kelly_fraction', 'kelly_window_trades', 'kelly_min_risk_pct', 'kelly_max_risk_pct',
      'macd_watchlist_min_score', 'macd_watchlist_pivot_window',
      'er_filter_period', 'er_filter_min_threshold', 'er_hysteresis_disable_threshold',
      'sl_atr_period', 'sl_atr_buffer_mult', 'sl_min_atr', 'sl_max_atr',
      'time_stop_candles', 'time_stop_min_mfe_r',
      'watchlist_removal_buffer_rank', 'scan_max_spread_pct', 'scan_min_listing_age_days',
      'signal_min_entry_score',
      'rate_limit_warning_interval_min', 'log_retention_days', 'trade_retention_days',
    ];

    numericFields.forEach(f => {
      if (c[f] !== undefined && c[f] !== null) {
        if (c[f] === '' || (typeof c[f] === 'string' && c[f].trim() === '')) {
          delete c[f];
        } else {
          const num = Number(c[f]);
          if (Number.isFinite(num)) c[f] = num;
          else delete c[f];
        }
      }
    });

    if (typeof c.anti_whipsaw_timeframes === 'string') {
      c.anti_whipsaw_timeframes = c.anti_whipsaw_timeframes.split(',').map(s => s.trim()).filter(Boolean);
    } else if (!Array.isArray(c.anti_whipsaw_timeframes)) {
      c.anti_whipsaw_timeframes = [];
    }
    if (c.anti_whipsaw_max_tf) {
      c.anti_whipsaw_max_tf = String(c.anti_whipsaw_max_tf).trim();
    }
    c.anti_whipsaw_per_strategy = c.anti_whipsaw_per_strategy !== false;

    c.htf_ema_cross_boost_enabled = c.htf_ema_cross_boost_enabled !== false;
    c.htf_ema_cross_interval = c.htf_ema_cross_interval || '4h';
    c.htf_ema_cross_prefer_fresh = c.htf_ema_cross_prefer_fresh !== false;
    c.htf_ema_cross_catalog_enabled = !!c.htf_ema_cross_catalog_enabled;
    c.macd_watchlist_ranking_enabled = !!c.macd_watchlist_ranking_enabled;
    c.macd_watchlist_interval = c.macd_watchlist_interval || 'default';
    c.macd_watchlist_mode = c.macd_watchlist_mode || 'all';
    c.macd_watchlist_follow_direction = c.macd_watchlist_follow_direction !== false;
    c.macd_watchlist_require_pattern = !!c.macd_watchlist_require_pattern;
    c.mtf_sync_candidate_filter_enabled = !!c.mtf_sync_candidate_filter_enabled;
    c.mtf_sync_skip_divergent = c.mtf_sync_skip_divergent !== false;
    c.mtf_sync_min_score = Math.min(100, Math.max(0, Number(c.mtf_sync_min_score ?? 50)));
    c.mtf_sync_entry_guard_enabled = !!c.mtf_sync_entry_guard_enabled;
    c.mtf_sync_entry_mode = c.mtf_sync_entry_mode === 'full_sync' ? 'full_sync' : 'partial_or_full';
    c.mtf_corr_risk_guard_enabled = !!c.mtf_corr_risk_guard_enabled;
    c.mtf_corr_max_overlap = Math.min(0.98, Math.max(0.3, Number(c.mtf_corr_max_overlap ?? 0.75)));
    c.er_filter_enabled = !!c.er_filter_enabled;
    c.er_filter_period = Math.min(100, Math.max(2, Math.round(Number(c.er_filter_period ?? 10) || 10)));
    c.er_filter_min_threshold = Math.min(0.95, Math.max(0.05, Number(c.er_filter_min_threshold ?? 0.30) || 0.30));
    c.er_filter_directional = !!c.er_filter_directional;
    c.er_filter_mode = c.er_filter_mode === 'live' ? 'live' : 'completed';
    c.er_ranking_boost_enabled = c.er_ranking_boost_enabled !== false;
    c.er_hysteresis_enabled = !!c.er_hysteresis_enabled;
    c.er_hysteresis_disable_threshold = Math.min(0.90, Math.max(0.01, Number(c.er_hysteresis_disable_threshold ?? 0.25) || 0.25));
    c.sl_atr_period = Math.min(100, Math.max(2, Math.round(Number(c.sl_atr_period ?? 14) || 14)));
    c.sl_atr_buffer_mult = Math.min(3, Math.max(0, Number(c.sl_atr_buffer_mult ?? 0.2)));
    c.sl_min_atr = Math.min(10, Math.max(0.1, Number(c.sl_min_atr ?? 1.2) || 1.2));
    c.sl_max_atr = Math.min(20, Math.max(c.sl_min_atr, Number(c.sl_max_atr ?? 2.5) || 2.5));
    c.time_stop_enabled = !!c.time_stop_enabled;
    c.time_stop_candles = Math.min(200, Math.max(1, Math.round(Number(c.time_stop_candles ?? 12) || 12)));
    c.time_stop_min_mfe_r = Math.min(5, Math.max(0, Number(c.time_stop_min_mfe_r ?? 0.5)));
    c.watchlist_removal_buffer_rank = Math.min(200, Math.max(0, Math.round(Number(c.watchlist_removal_buffer_rank ?? 0) || 0)));
    c.scan_max_spread_pct = Math.min(5, Math.max(0, Number(c.scan_max_spread_pct ?? 0) || 0));
    c.scan_min_listing_age_days = Math.min(3650, Math.max(0, Math.round(Number(c.scan_min_listing_age_days ?? 0) || 0)));
    c.signal_scoring_enabled = !!c.signal_scoring_enabled;
    c.signal_min_entry_score = Math.min(100, Math.max(0, Math.round(Number(c.signal_min_entry_score ?? 75))));
    c.signal_score_weights = {
      htf_trend: Math.max(0, Number(cfg.signal_score_w_htf ?? 25)),
      regime_quality: Math.max(0, Number(cfg.signal_score_w_regime ?? 25)),
      pullback_quality: Math.max(0, Number(cfg.signal_score_w_pullback ?? 20)),
      volume_confirm: Math.max(0, Number(cfg.signal_score_w_volume ?? 15)),
      relative_momentum: Math.max(0, Number(cfg.signal_score_w_momentum ?? 10)),
      liquidity_quality: Math.max(0, Number(cfg.signal_score_w_liquidity ?? 5)),
    };
    delete c.signal_score_w_htf;
    delete c.signal_score_w_regime;
    delete c.signal_score_w_pullback;
    delete c.signal_score_w_volume;
    delete c.signal_score_w_momentum;
    delete c.signal_score_w_liquidity;
    c.anti_whipsaw_sl_only = !!c.anti_whipsaw_sl_only;

    c.scanner_weights = {
      momentum: Number(cfg.scanner_weights_momentum || 0) / 100,
      volatility: Number(cfg.scanner_weights_volatility || 0) / 100,
      trend: Number(cfg.scanner_weights_trend || 0) / 100
    };

    // Remove flattened UI fields after bundling into scanner_weights object
    delete c.scanner_weights_momentum;
    delete c.scanner_weights_volatility;
    delete c.scanner_weights_trend;

    if (c.hibernation_grace_period_sec !== undefined && c.hibernation_grace_period_sec !== null && c.hibernation_grace_period_sec !== '') {
      const num = Number(c.hibernation_grace_period_sec);
      if (Number.isFinite(num)) c.hibernation_grace_period_sec = num;
      else delete c.hibernation_grace_period_sec;
    } else {
      delete c.hibernation_grace_period_sec;
    }

    // UI Conversion: UI percentage back to backend decimal
    if (c.slippage_warning_threshold !== undefined && c.slippage_warning_threshold !== null && c.slippage_warning_threshold !== '') {
      const num = Number(c.slippage_warning_threshold);
      if (Number.isFinite(num)) c.slippage_warning_threshold = num / 100;
      else delete c.slippage_warning_threshold;
    } else {
      delete c.slippage_warning_threshold;
    }
    c.strategy_variants = (cfg.strategy_variants || []).filter(Boolean).map((v) => {
      return coerceAndSanitizeConfig({ ...v, strategy_label: v.strategy_label || 'Variant' }, true);
    });

    // Clean up temporary UI fields
    Object.keys(c).forEach(k => {
      if (k.startsWith('signal_params_') && k !== 'signal_params') {
        delete c[k];
      }
    });

    return c;
  }, [cfg, presetName, loadedPresetName, generatedPresetName, editingVariantIdx, baseConfigBackup, initialConfig?.strategy_label]);

  // Atomically sync variant list updates across both cfg and baseConfigBackup (and keep editingVariantIdx valid)
  const updateVariantsList = React.useCallback((updater) => {
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setIsDirty(true);
    setHasPendingSessionChanges(true);

    const sourceList = (editingVariantIdx !== null && baseConfigBackup)
      ? (baseConfigBackup.strategy_variants || [])
      : (cfg.strategy_variants || []);
    const nextVariants = updater(Array.isArray(sourceList) ? sourceList : []);
    const editingTarget = (editingVariantIdx !== null) ? sourceList[editingVariantIdx] : null;

    if (editingVariantIdx !== null && baseConfigBackup) {
      const updatedBackup = { ...baseConfigBackup, strategy_variants: nextVariants };
      const survivingIdx = editingTarget
        ? (nextVariants.indexOf(editingTarget) !== -1
            ? nextVariants.indexOf(editingTarget)
            : nextVariants.findIndex(v => v?.strategy_label === editingTarget.strategy_label))
        : -1;

      if (survivingIdx === -1) {
        setBaseConfigBackup(null);
        setEditingVariantIdx(null);
        const restoredBase = flattenConfig(updatedBackup);
        setCfg(restoredBase);
        if (!isEdit) persistDraft(restoredBase, loadedPresetName);
      } else {
        setEditingVariantIdx(survivingIdx);
        setBaseConfigBackup(updatedBackup);
        setCfg(prev => ({ ...prev, strategy_variants: nextVariants }));
      }
    } else {
      const nextCfg = { ...cfg, strategy_variants: nextVariants };
      setCfg(nextCfg);
      if (!isEdit) persistDraft(nextCfg, loadedPresetName);
    }
  }, [editingVariantIdx, baseConfigBackup, cfg, isEdit, persistDraft, loadedPresetName]);

  const savePreset = React.useCallback(async (explicitName, options = {}) => {
    const resolvePresetName = () => {
      if (explicitName) return explicitName;
      if (presetName) return presetName;
      if (explicitName === undefined && loadedPresetName) return loadedPresetName;
      return generatedPresetName || '';
    };

    const name = resolvePresetName().trim();
    console.log(`[ConfigModal] Attempting to save preset: "${name}"`);

    try {
      if (!validate(cfg)) {
        console.warn('[ConfigModal] Validation failed for preset save. Check other tabs for errors.');
        addAlert({
          level: 'error',
          title: 'Validation Failed',
          message: 'The strategy configuration has errors. Please check the Scanner, Strategy, and Risk tabs before saving.'
        });
        return;
      }

      if (!name) {
        addAlert({ level: 'warn', title: 'Missing Name', message: 'Please provide a name for this strategy preset.' });
        return;
      }

      const isEditingVariant = editingVariantIdx !== null;
      if (isEditingVariant && baseConfigBackup) {
        const lowerName = name.toLowerCase();
        const baseLabel = (baseConfigBackup.strategy_label || '').trim().toLowerCase();
        const siblingConflict = (baseConfigBackup.strategy_variants || []).some(
          (v, idx) => idx !== editingVariantIdx && (v?.strategy_label || '').trim().toLowerCase() === lowerName
        );
        if ((baseLabel && baseLabel === lowerName) || siblingConflict) {
          addAlert({
            level: 'error',
            title: 'Duplicate Strategy Label',
            message: `Another active strategy or variant already uses "${name}". Choose a unique name to avoid colliding stats and edits.`
          });
          return;
        }
      }

      setIsSaving(true);
      let sourceConfig;
      try {
        sourceConfig = isEditingVariant ? coerceAndSanitizeConfig(cfg, true) : buildConfigToSave();
      } catch (buildErr) {
        console.error('[ConfigModal] Critical error building config:', buildErr);
        addAlert({ level: 'error', title: 'Internal Error', message: 'Failed to construct configuration object. Check console for details.' });
        setIsSaving(false);
        return;
      }

      console.log(`[ConfigModal] Sending save request to API for "${name}"...`);

      const presetVariants = isEditingVariant
        ? []
        : (Array.isArray(sourceConfig.strategy_variants)
            ? sourceConfig.strategy_variants.map(v => coerceAndSanitizeConfig(v, true))
            : []);
      const presetPayload = {
        ...sourceConfig,
        strategy_label: name,
        strategy_variants: presetVariants
      };

      const saveOpts = typeof options?.overwrite === 'boolean' ? { overwrite: options.overwrite } : {};
      const res = await presetsAPI.save(name, presetPayload, saveOpts);

      if (res && res.data) {
        console.log(`[ConfigModal] Preset "${name}" saved successfully.`);
        setPresets(prev => {
          const safePrev = Array.isArray(prev) ? prev : [];
          const savedPreset = res.data?.preset || res.data;
          if (!savedPreset || typeof savedPreset !== 'object' || !savedPreset.name) {
            return safePrev;
          }
          const nextPresets = [...safePrev.filter(p => p && p.name !== name), savedPreset];
          return nextPresets.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        });
        setPresetName('');
        hasUserLocalOverrideRef.current = true;
        const editedLabel = String(cfg.strategy_label || '').trim();
        const libraryCopyOnly = sessionActive && name !== editedLabel;
        if (libraryCopyOnly) {
          // Save As creates a library copy; never rename an attached strategy.
          addAlert({ level: 'info', title: 'Preset Copy Saved', message: 'The running session and strategy identity were not changed.' });
        } else if (!isEditingVariant) {
          setLoadedPresetName(name);
          setCfg(prev => {
            const nextCfg = { ...prev, strategy_label: name };
            if (!isEdit) persistDraft(nextCfg, name);
            return nextCfg;
          });
        } else {
          // Sync updated variant back into baseConfigBackup and cfg.strategy_variants so Done/Apply keeps the update
          const stagedCopy = { ...sourceConfig, strategy_label: name, strategy_variants: [] };
          setBaseConfigBackup(prevBackup => {
            if (!prevBackup) return prevBackup;
            const variants = [...(prevBackup.strategy_variants || [])];
            if (editingVariantIdx >= 0 && editingVariantIdx < variants.length) {
              variants[editingVariantIdx] = stagedCopy;
            }
            return { ...prevBackup, strategy_variants: variants };
          });
          setCfg(prev => {
            const variants = [...(prev.strategy_variants || [])];
            if (editingVariantIdx >= 0 && editingVariantIdx < variants.length) {
              variants[editingVariantIdx] = stagedCopy;
            }
            return { ...prev, strategy_label: name, strategy_variants: variants };
          });
          setHasPendingSessionChanges(true);
        }
        recordRecentlyUsed(name);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('presets:updated'));
        }
        if (!libraryCopyOnly) {
          if (isEdit && !isEditingVariant) setHasPendingSessionChanges(true);
          setIsDirty(false);
        }
        setSaveSuccess(true);
        addAlert({ level: 'success', title: 'Preset Saved', message: `Strategy "${name}" has been stored in the database.` });
        setTimeout(() => setSaveSuccess(false), 2000);
      }
    } catch (e) {
      console.error('[ConfigModal] Error saving preset:', e);

      const errMsg = formatApiErrorMessage(e, 'Could not store strategy preset in the database.');

      addAlert({
        level: 'error',
        title: e.response?.status === 409 ? 'Preset Already Exists' : 'Save Failed',
        message: errMsg
      });
    } finally {
      setIsSaving(false);
    }
  }, [validate, cfg, presetName, loadedPresetName, generatedPresetName, buildConfigToSave, addAlert, editingVariantIdx, baseConfigBackup, recordRecentlyUsed, isEdit, sessionActive, persistDraft]);

  const loadPreset = React.useCallback((p) => {
    const presetLabel = p.name || p.config?.strategy_label;

    // Loading a preset is structural replacement, not a parameter edit.
    // The base is immutable during the entire active session, including pause.
    if (sessionActive) {
      addAlert({
        level: 'warn',
        title: 'Base Strategy Locked',
        message: 'Edit the current base parameters or add this preset as a variant. Stop the session before loading a different base.'
      });
      return;
    }

    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setEditingVariantIdx(null);
    setBaseConfigBackup(null);

    const baseSourceVariants = baseConfigBackup?.strategy_variants || cfg.strategy_variants || [];

    // Load variants from the preset if present, otherwise fall back to non-conflicting existing variants
    const presetSavedVariants = (Array.isArray(p.config?.strategy_variants) && p.config.strategy_variants.length > 0)
      ? p.config.strategy_variants
      : null;

    // Safety: during an active session, never silently drop running or in-trade variants when loading another Base preset
    let targetVariants = presetSavedVariants || baseSourceVariants;
    let preservedRunningCount = 0;
    if (sessionActive && presetSavedVariants) {
      const protectedExisting = baseSourceVariants.filter((v) => {
        const lbl = v?.strategy_label;
        if (!lbl || lbl === p.name || lbl === presetLabel) return false;
        const st = runtimeStatusByName.get(lbl) || resolvePresetRuntimeStatus(lbl, presetRuntimeContext);
        return Boolean(st && !st.canRemoveVariant);
      });
      if (protectedExisting.length > 0) {
        const seen = new Set(protectedExisting.map((v) => v.strategy_label));
        const merged = [...protectedExisting];
        for (const pv of presetSavedVariants) {
          const pvLbl = pv?.strategy_label;
          if (!pvLbl || pvLbl === p.name || pvLbl === presetLabel || seen.has(pvLbl)) continue;
          if (merged.length >= CONFIG_LIMITS.MAX_VARIANTS) break;
          seen.add(pvLbl);
          merged.push(pv);
        }
        preservedRunningCount = protectedExisting.length;
        targetVariants = merged;
      }
    }

    // Deduplicate: If promoting preset "X" to base, strip any matching variant entry from strategy_variants
    const filteredVariants = targetVariants
      .filter(v => v && v.strategy_label !== p.name && v.strategy_label !== presetLabel)
      .map(v => coerceAndSanitizeConfig(v, true));
    const wasDeduplicated = targetVariants.length !== filteredVariants.length;

    const cleanedConfig = {
      ...(p.config || {}),
      strategy_label: p.name || presetLabel || cfg.strategy_label,
      strategy_variants: filteredVariants
    };
    delete cleanedConfig.paused;
    delete cleanedConfig.paused_strategies;

    if (isEdit || sessionActive) {
      cleanedConfig.trading_mode = cfg.trading_mode;
      cleanedConfig.paper_mode = cfg.paper_mode;
    }

    const next = flattenConfig(cleanedConfig);
    setCfg(next);
    setLoadedPresetName(p.name);
    setPresetName(p.name);
    setPresetLoaded(true);
    recordRecentlyUsed(p.name);
    validate(next);
    setIsDirty(false);
    setHasPendingSessionChanges(true);
    if (!isEdit) persistDraft(next, p.name);

    const dedupNote = wasDeduplicated ? ` (Removed "${p.name}" from variants list)` : '';
    const preservedNote = preservedRunningCount > 0
      ? ` Preserved ${preservedRunningCount} running/protected variant${preservedRunningCount === 1 ? '' : 's'}.`
      : '';
    addAlert({
      level: 'success',
      title: 'Preset Loaded',
      message: (isEdit || sessionActive)
        ? `Preset "${p.name}" strategy parameters loaded into active ${cfg.trading_mode ? cfg.trading_mode.toUpperCase() : 'PAPER'} session.${dedupNote}${preservedNote}`
        : `Active base configuration set to "${p.name}".${dedupNote}`
    });
  }, [validate, addAlert, isEdit, sessionActive, presetRuntimeContext, runtimeStatusByName, cfg.trading_mode, cfg.paper_mode, cfg.strategy_variants, cfg.strategy_label, baseConfigBackup, recordRecentlyUsed, persistDraft]);

  // Variant editing handlers - allows customizing a variant without replacing or losing the base configuration
  const startEditingVariant = React.useCallback((variantPresetOrObj, vIndex) => {
    // If user clicks Edit on the variant already being tuned, preserve unsaved edits and jump to last edited location
    if (editingVariantIdx !== null && editingVariantIdx === vIndex) {
      navigateToLastEdited('summary');
      return;
    }

    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;

    let cleanBase;
    if (editingVariantIdx === null) {
      cleanBase = coerceAndSanitizeConfig(cfg, false);
    } else {
      // Switching directly from one variant to another: commit current variant edits into base first
      const rawBase = coerceAndSanitizeConfig(baseConfigBackup || cfg, false);
      const variants = [...(rawBase.strategy_variants || [])];
      const currentSanitized = coerceAndSanitizeConfig(cfg, true);
      delete currentSanitized.strategy_variants;
      currentSanitized.strategy_label = cfg.strategy_label || `Variant ${editingVariantIdx + 1}`;
      if (editingVariantIdx >= 0 && editingVariantIdx < variants.length) {
        variants[editingVariantIdx] = currentSanitized;
      }
      rawBase.strategy_variants = variants;
      cleanBase = rawBase;
    }

    const currentBase = flattenConfig(cleanBase);
    setBaseConfigBackup(currentBase);

    let vData = null;
    if (cleanBase.strategy_variants && cleanBase.strategy_variants[vIndex]) {
      vData = { ...cleanBase.strategy_variants[vIndex] };
    } else if (variantPresetOrObj) {
      vData = { ...(variantPresetOrObj.config || variantPresetOrObj) };
    }

    if (!vData) return;
    const cleanVariant = vData.__flattened ? coerceAndSanitizeConfig(vData, true) : { ...vData };
    const label = variantPresetOrObj?.name || cleanVariant.strategy_label || `Variant ${vIndex + 1}`;
    cleanVariant.strategy_label = label;

    setEditingVariantIdx(vIndex);
    const fullVariantCfg = {
      ...resolveStrategyConfig(cleanBase, cleanVariant),
      strategy_label: label,
      strategy_variants: currentBase.strategy_variants || [] // CRITICAL: Preserve base variants list!
    };
    delete fullVariantCfg.__flattened;

    setCfg(flattenConfig(fullVariantCfg));
    // CRITICAL: loadedPresetName is strictly for the active base preset. DO NOT overwrite with variant name.
    setIsDirty(false);
    navigateToLastEdited('summary');

    addAlert({
      level: 'info',
      title: 'Variant Editing Active',
      message: `Tuning variant "${label}". Base strategy "${currentBase.strategy_label || 'Base'}" is preserved.`
    });
  }, [cfg, editingVariantIdx, baseConfigBackup, addAlert, navigateToLastEdited]);

  const saveVariantChanges = React.useCallback(() => {
    const errs = getValidationErrors(cfg);
    const errKeys = Object.keys(errs).filter(k => !k.endsWith('_warn'));
    if (errKeys.length > 0) {
      const firstKey = errKeys[0];
      const targetTab = TAB_ERROR_MAP[firstKey];
      const targetSection = SECTION_ERROR_MAP[firstKey];
      if (targetTab) {
        handleSectionChange(targetTab, targetSection || null);
      } else if (targetSection) {
        handleSectionInteract(targetSection);
        setOpenSectionId(targetSection);
      }
      return;
    }

    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;

    if (!baseConfigBackup) {
      addAlert({ level: 'error', title: 'Base Configuration Unavailable', message: 'Close and reopen the editor before staging the variant.' });
      return;
    }
    const base = baseConfigBackup;
    const currentVariants = [...(base.strategy_variants || [])].filter(Boolean);
    const sanitizedVariant = coerceAndSanitizeConfig(cfg, true);
    delete sanitizedVariant.strategy_variants;

    const variantLabel = (cfg.strategy_label || (editingVariantIdx !== null ? `Variant ${editingVariantIdx + 1}` : 'Variant')).trim();
    const variantLower = variantLabel.toLowerCase();
    const baseLabelLower = (base.strategy_label || '').trim().toLowerCase();
    const siblingConflict = currentVariants.some(
      (v, idx) => idx !== editingVariantIdx && (v?.strategy_label || '').trim().toLowerCase() === variantLower
    );
    if ((baseLabelLower && baseLabelLower === variantLower) || siblingConflict) {
      addAlert({
        level: 'error',
        title: 'Duplicate Strategy Label',
        message: `"${variantLabel}" is already used by the base strategy or another variant. Rename this variant before staging.`
      });
      return;
    }
    sanitizedVariant.strategy_label = variantLabel;

    if (editingVariantIdx !== null && editingVariantIdx >= 0 && editingVariantIdx < currentVariants.length) {
      currentVariants[editingVariantIdx] = sanitizedVariant;
    } else {
      currentVariants.push(sanitizedVariant);
    }

    const updatedBase = flattenConfig({
      ...base,
      strategy_variants: currentVariants
    });

    setCfg(updatedBase);
    setBaseConfigBackup(null);
    setEditingVariantIdx(null);
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    if (!isEdit) persistDraft(updatedBase, loadedPresetName);

    addAlert({
      level: 'success',
      title: 'Variant Changes Staged',
      message: `Updated "${variantLabel}". Apply Changes to persist this update.`
    });
    setSection('presets');
  }, [cfg, baseConfigBackup, editingVariantIdx, validate, addAlert, isEdit, persistDraft, loadedPresetName]);

  const exitVariantEditing = React.useCallback(() => {
    const root = baseConfigBackup || baseConfig;
    if (!root) {
      addAlert({ level: 'error', title: 'Base Configuration Unavailable', message: 'Close and reopen the editor to restore the base configuration.' });
      return;
    }
    setCfg(flattenConfig(root));
    setBaseConfigBackup(null);
    setEditingVariantIdx(null);
    setIsDirty(hasPendingSessionChangesRef.current);
    setSection('presets');
    addAlert({
      level: 'info',
      title: 'Exited Variant Editing',
      message: 'Returned to base strategy.'
    });
  }, [baseConfigBackup, baseConfig, addAlert]);

  const promoteVariantToBaseByIndex = React.useCallback((targetIdx = editingVariantIdx) => {
    const cleanBase = baseConfigBackup ? coerceAndSanitizeConfig(baseConfigBackup, false) : coerceAndSanitizeConfig(cfg, false);
    const variantsList = [...(cleanBase.strategy_variants || [])].filter(Boolean);

    const isEditingTarget = editingVariantIdx !== null && (targetIdx === null || targetIdx === editingVariantIdx);
    const rawTargetVariant = isEditingTarget
      ? coerceAndSanitizeConfig(cfg, true)
      : (variantsList[targetIdx] ? coerceAndSanitizeConfig(variantsList[targetIdx], true) : null);

    if (!rawTargetVariant) return;

    const variantLabel = rawTargetVariant.strategy_label || 'Promoted Strategy';

    if (sessionActive) {
      addAlert({
        level: 'warn',
        title: 'Base Strategy Locked',
        message: 'The base cannot be replaced while the session is active, even if paused or there are no open trades.'
      });
      return;
    }

    const remainingVariants = variantsList
      .filter((v, i) => i !== targetIdx && v.strategy_label !== variantLabel)
      .map(v => coerceAndSanitizeConfig(v, true));

    const resolvedTarget = resolveStrategyConfig(cleanBase, rawTargetVariant);
    const newBaseConfig = {
      ...resolvedTarget,
      strategy_label: variantLabel,
      strategy_variants: remainingVariants
    };
    if (isEdit || sessionActive) {
      newBaseConfig.trading_mode = cleanBase.trading_mode;
      newBaseConfig.paper_mode = cleanBase.paper_mode;
    }

    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    const flattenedBase = flattenConfig(newBaseConfig);
    setCfg(flattenedBase);
    setBaseConfigBackup(null);
    setEditingVariantIdx(null);
    setLoadedPresetName(variantLabel);
    setPresetName(variantLabel);
    recordRecentlyUsed(variantLabel);
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    if (!isEdit) persistDraft(flattenedBase, variantLabel);

    addAlert({
      level: 'success',
      title: 'Promoted to Base Strategy',
      message: `"${variantLabel}" is now the active base strategy.`
    });
    setSection('presets');
  }, [baseConfigBackup, cfg, editingVariantIdx, isEdit, sessionActive, presetRuntimeContext, persistDraft, addAlert, recordRecentlyUsed]);

  const promoteVariantToBase = React.useCallback(() => {
    promoteVariantToBaseByIndex(editingVariantIdx);
  }, [promoteVariantToBaseByIndex, editingVariantIdx]);

  const [promotingStrategyLabel, setPromotingStrategyLabel] = useState(null);
  const hasFetchedPromoHistoryRef = useRef(false);

  useEffect(() => {
    if (
      section === 'presets' &&
      !hasFetchedPromoHistoryRef.current &&
      (!Array.isArray(tradeHistory) || tradeHistory.length === 0)
    ) {
      hasFetchedPromoHistoryRef.current = true;
      fetchTradeHistory?.('all', 250);
    }
  }, [section, tradeHistory, fetchTradeHistory]);

  const canonicalModalConfig = useMemo(() => {
    if (section !== 'presets') return cfg;
    return buildConfigToSave();
  }, [section, buildConfigToSave, cfg]);

  const promotionPanelMode =
    presetTabFilter === 'live' || presetTabFilter === 'testnet' || presetTabFilter === 'paper'
      ? presetTabFilter
      : (cfg.trading_mode || (cfg.paper_mode ? 'paper' : 'live'));

  const {
    promotionEvents,
    promotionEventsLoading,
    recordPromotionEvent,
  } = usePromotionEvents({ mode: promotionPanelMode, enabled: section === 'presets' });

  const handlePromotePastWeekFromModal = React.useCallback(async (item, options = {}) => {
    if (!item) return false;
    const {
      action = 'promote',
      riskPlan: explicitPlan = null,
      pauseStrategy = false,
      slAdjustment = null,
      slotPlan = null,
      tunePlan = null,
      windowDays,
      updateActive = false,
      activateIfInactive = false,
      activationMode = 'variant',
      savePreset = true,
    } = options;
    const resolvedAction = action === 'demote' ? 'demote' : (action === 'tune' ? 'tune' : 'promote');
    const isDemote = resolvedAction === 'demote';
    const isTune = resolvedAction === 'tune';
    const { strategyLabel: targetLabel, effectiveConfig, locationFlags } = item;
    const activePlan = explicitPlan || (isDemote ? item.demoteRiskPlan : item.riskPlan);
    setPromotingStrategyLabel(targetLabel);

    const actionsTaken = [];
    try {
      if (updateActive || activateIfInactive) {
        const canonicalBase = buildConfigToSave();
        const activeResult = buildActiveConfigPromotionUpdate({
          activeConfig: canonicalBase,
          strategyLabel: targetLabel,
          riskPlan: activePlan,
          action: resolvedAction,
          pauseStrategy,
          slAdjustment,
          slotPlan,
          tunePlan,
          fallbackConfig: effectiveConfig,
          activateIfInactive,
          activationMode,
        });

        if (activeResult.cappedVariants) {
          addAlert({
            level: 'warn',
            title: 'Variant Limit Reached',
            message: `Cannot add "${targetLabel}" because active variants reached the maximum (${CONFIG_LIMITS.MAX_VARIANTS}).`,
          });
          if (!savePreset) return false;
        } else if (activeResult.patch && activeResult.appliedAs !== 'none') {
          hasUserLocalOverrideRef.current = true;
          suppressDraftSaveRef.current = false;

          let nextFlattenedForDraft = null;
          let nextLoadedLabel = loadedPresetName;

          if (editingVariantIdx !== null && baseConfigBackup) {
            const updatedBackup = flattenConfig(activeResult.updatedConfig);
            setBaseConfigBackup(updatedBackup);
            setCfg((prev) => {
              const next = {
                ...prev,
                strategy_variants: activeResult.updatedConfig.strategy_variants || [],
                ...(activeResult.patch.paused_strategies
                  ? { paused_strategies: activeResult.patch.paused_strategies }
                  : {}),
              };
              if (activeResult.appliedAs === 'variant' && activeResult.variantIndex === editingVariantIdx) {
                if (activePlan.scaleRiskPerTrade !== false) {
                  next.risk_pct_per_trade = activePlan.nextRiskPerTrade;
                }
                if (activePlan.scaleCapacity !== false) {
                  next.max_total_risk_pct = activePlan.nextMaxTotalRisk;
                }
                if (slAdjustment?.updates) {
                  for (const slKey of ['sl_distance_pct', 'sl_min_pct', 'sl_max_pct', 'trailing_stop_distance_pct']) {
                    if (Object.prototype.hasOwnProperty.call(slAdjustment.updates, slKey)) {
                      next[slKey] = slAdjustment.updates[slKey];
                    }
                  }
                }
                const slotAndTuneUpdates = sanitizeSlotAndTunePatch({ slotPlan, tunePlan });
                if (Object.keys(slotAndTuneUpdates).length > 0) {
                  Object.assign(next, slotAndTuneUpdates);
                }
              }
              return next;
            });
            nextFlattenedForDraft = updatedBackup;
          } else {
            const flattenedUpdated = flattenConfig(activeResult.updatedConfig);
            setCfg(flattenedUpdated);
            nextFlattenedForDraft = flattenedUpdated;
            if (activeResult.appliedAs === 'activated_base') {
              setLoadedPresetName(targetLabel);
              setPresetName(targetLabel);
              nextLoadedLabel = targetLabel;
            }
          }

          if (isEdit && sessionActive && strategyId) {
            await sessionAPI.update(strategyId, activeResult.patch);
            updateConfig(activeResult.patch);
            actionsTaken.push(
              activeResult.appliedAs === 'variant' || activeResult.appliedAs === 'activated_variant'
                ? 'running variant'
                : 'running session'
            );
          } else {
            updateConfig(activeResult.patch);
            if (!isEdit && nextFlattenedForDraft) {
              persistDraft(nextFlattenedForDraft, nextLoadedLabel);
            }
            setIsDirty(true);
            setHasPendingSessionChanges(true);
            actionsTaken.push('active config');
          }
          if (isDemote && pauseStrategy) {
            actionsTaken.push('paused');
          }
          recordRecentlyUsed(targetLabel);
        }
      }

      if (savePreset) {
        const { name, payload } = buildPromotedPresetPayload({
          preset: locationFlags?.matchedPreset || null,
          fallbackConfig: effectiveConfig,
          strategyLabel: targetLabel,
          riskPlan: activePlan,
          action: resolvedAction,
          slAdjustment,
          slotPlan,
          tunePlan,
        });
        const res = await presetsAPI.save(name, payload, { overwrite: true });
        if (res?.data) {
          const savedPreset = res.data?.preset || res.data;
          setPresets((prev) => {
            const safePrev = Array.isArray(prev) ? prev : [];
            const nextObj = (savedPreset && typeof savedPreset === 'object' && savedPreset.name)
              ? savedPreset
              : { name, config: payload };
            return [...safePrev.filter((p) => p && p.name !== name), nextObj].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
          });
          recordRecentlyUsed(name);
          actionsTaken.push(`preset "${name}"`);
        }
      }

      if (actionsTaken.length > 0) {
        recordPromotionEvent(
          buildPromotionEventPayload({
            item,
            action: resolvedAction,
            riskPlan: activePlan,
            mode: promotionPanelMode,
            appliedTargets: actionsTaken,
            pauseStrategy,
            slAdjustment,
            slotPlan,
            tunePlan,
            sustainabilityOverride: Boolean(options?.sustainabilityOverride),
            windowDays,
            source: 'presets_modal',
          })
        ).catch(() => {});
      }

      const changeSummary = summarizePromotionChanges({
        action: resolvedAction,
        riskPlan: activePlan,
        slAdjustment,
        slotPlan,
        tunePlan,
        pauseStrategy,
      });
      const detailParts = [];
      if (changeSummary.riskChanged) detailParts.push(`${formatRiskPct(activePlan.nextRiskPerTrade)}/trade`);
      if (changeSummary.capacityChanged) detailParts.push(`${formatRiskPct(activePlan.nextMaxTotalRisk)} cap`);
      if (slAdjustment?.hasChange && slAdjustment?.summary) detailParts.push(slAdjustment.summary);
      if (slotPlan?.hasChange && slotPlan?.summary) detailParts.push(slotPlan.summary);
      if (tunePlan?.hasChange && tunePlan?.summary) detailParts.push(tunePlan.summary);
      if (changeSummary.pauseChanged) detailParts.push('paused');
      addAlert({
        level: 'success',
        title: isTune
          ? `Strategy Tuned (${changeSummary.summaryLabel || 'Config Updated'})`
          : isDemote
            ? `Strategy Demoted (${changeSummary.summaryLabel || '0.5× Risk'})`
            : `Strategy Promoted (${changeSummary.summaryLabel || '2× Risk'})`,
        message: `"${targetLabel}" updated${detailParts.length > 0 ? `: ${detailParts.join(' · ')}` : ''} (${actionsTaken.join(' & ')}).`,
      });
      return true;
    } catch (err) {
      addAlert({
        level: 'error',
        title: isTune ? 'Tuning Failed' : (isDemote ? 'Demotion Failed' : 'Promotion Failed'),
        message: formatApiErrorMessage(err, isTune ? 'Could not persist strategy slot or tune adjustments.' : (isDemote ? 'Could not persist halved risk limits.' : 'Could not persist doubled risk limits.')),
      });
      return false;
    } finally {
      setPromotingStrategyLabel(null);
    }
  }, [buildConfigToSave, editingVariantIdx, baseConfigBackup, loadedPresetName, isEdit, sessionActive, strategyId, updateConfig, persistDraft, recordRecentlyUsed, addAlert, promotionPanelMode, recordPromotionEvent]);

  const openPresetCompare = React.useCallback((leftId = '__active__', rightId = '') => {
    setCompareModalState({ open: true, leftId, rightId, activeSnapshot: buildConfigToSave() });
  }, [buildConfigToSave]);

  const handleCompareOpenChange = React.useCallback((open) => {
    setCompareModalState((prev) => (open ? { ...prev, open: true } : { ...prev, open: false, activeSnapshot: null }));
  }, []);

  const handleApplySelectedPresetFields = React.useCallback((patch, sourceName, count) => {
    if (!patch || typeof patch !== 'object' || Object.keys(patch).length === 0) return;
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;

    const flattenedPatch = { ...patch };
    if (patch.signal_params && typeof patch.signal_params === 'object') {
      Object.entries(patch.signal_params).forEach(([k, v]) => {
        flattenedPatch[`signal_params_${k}`] = v;
      });
    }

    if (editingVariantIdx !== null && baseConfigBackup) {
      const nextBase = {
        ...baseConfigBackup,
        ...patch,
        ...(patch.signal_params && typeof patch.signal_params === 'object'
          ? { signal_params: { ...(baseConfigBackup.signal_params || {}), ...patch.signal_params } }
          : {}),
      };
      setBaseConfigBackup(nextBase);
      if (!isEdit) persistDraft(nextBase, loadedPresetName);
    } else {
      setCfg((prev) => {
        const next = { ...prev, ...flattenedPatch };
        if (patch.signal_params && typeof patch.signal_params === 'object') {
          next.signal_params = { ...(prev.signal_params || {}), ...patch.signal_params };
        }
        validate(next);
        if (!isEdit) persistDraft(next, loadedPresetName);
        return next;
      });
    }

    setIsDirty(true);
    setHasPendingSessionChanges(true);
    addAlert({
      level: 'success',
      title: 'Fields Copied to Draft',
      message: `Applied ${count} parameter${count === 1 ? '' : 's'} from "${sourceName}" into active draft.`,
    });
  }, [editingVariantIdx, baseConfigBackup, isEdit, loadedPresetName, persistDraft, validate, addAlert]);

  const handleRollbackTimelineFromModal = React.useCallback(async (rollbackPlan, options = {}) => {
    if (!(rollbackPlan?.canRollback || rollbackPlan?.canApply)) return false;
    const targetLabel = rollbackPlan.target?.strategyLabel || rollbackPlan.strategyLabel || 'Strategy';
    const restoredCount = rollbackPlan.activeItems?.length || rollbackPlan.appliedChanges?.length || rollbackPlan.reversibleItems?.length || 0;
    setPromotingStrategyLabel(targetLabel);
    try {
      const actionsTaken = [];
      if (options.updateActive !== false && rollbackPlan.activePatch && Object.keys(rollbackPlan.activePatch).length > 0) {
        const currentCanonical = buildConfigToSave();
        const nextCanonical = { ...currentCanonical, ...rollbackPlan.activePatch };

        if (editingVariantIdx !== null && baseConfigBackup) {
          const flattenedBaseBackup = flattenConfig(nextCanonical);
          setBaseConfigBackup(flattenedBaseBackup);
          const updatedVariant = Array.isArray(nextCanonical.strategy_variants)
            ? nextCanonical.strategy_variants[editingVariantIdx]
            : null;
          if (updatedVariant) {
            const resolvedVariant = resolveStrategyConfig(nextCanonical, updatedVariant);
            const flattenedVariant = flattenConfig(resolvedVariant);
            setCfg({
              ...flattenedVariant,
              strategy_variants: nextCanonical.strategy_variants || [],
            });
          }
        } else {
          setCfg(flattenConfig(nextCanonical));
          persistDraft(nextCanonical, loadedPresetName);
        }

        if (isEdit && sessionActive && strategyId) {
          await sessionAPI.update(strategyId, rollbackPlan.activePatch);
          updateConfig(rollbackPlan.activePatch);
          actionsTaken.push('active session');
        } else {
          updateConfig(rollbackPlan.activePatch);
          actionsTaken.push('active draft');
        }
      }

      if (options.savePreset && rollbackPlan.presetResult?.name && rollbackPlan.presetResult?.payload) {
        const { name, payload } = rollbackPlan.presetResult;
        const res = await presetsAPI.save(name, payload, { overwrite: true });
        const savedPreset = res?.data?.preset || res?.data;
        setPresets((prev) => {
          const safePrev = Array.isArray(prev) ? prev : [];
          const nextObj = (savedPreset && typeof savedPreset === 'object' && savedPreset.name)
            ? savedPreset
            : { name, config: payload };
          return [...safePrev.filter((p) => p && p.name !== name), nextObj].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        });
        actionsTaken.push(`preset "${name}"`);
      }

      if (actionsTaken.length > 0 && rollbackPlan.auditPayload) {
        recordPromotionEvent({
          ...rollbackPlan.auditPayload,
          mode: promotionPanelMode || rollbackPlan.auditPayload.mode,
          applied_targets: actionsTaken,
          source: 'presets_modal',
        }).catch(() => {});
      }

      addAlert({
        level: 'success',
        title: 'Timeline Rollback Applied',
        message: `"${targetLabel}" restored ${restoredCount} parameter${restoredCount === 1 ? '' : 's'} (${actionsTaken.join(' & ')}).`,
      });
      return true;
    } catch (err) {
      addAlert({
        level: 'error',
        title: 'Rollback Failed',
        message: formatApiErrorMessage(err, 'Could not apply timeline rollback.'),
      });
      return false;
    } finally {
      setPromotingStrategyLabel(null);
    }
  }, [buildConfigToSave, editingVariantIdx, baseConfigBackup, loadedPresetName, isEdit, sessionActive, strategyId, updateConfig, persistDraft, addAlert, promotionPanelMode, recordPromotionEvent]);

  const handleOpenSaveAsNew = React.useCallback((presetToCopy = null) => {
    const targetConfig = presetToCopy ? presetToCopy.config : cfg;
    const rawTargetName = presetToCopy ? presetToCopy.name : cfg.strategy_label;
    const savedLimit = (() => {
      try {
        const s = typeof localStorage !== 'undefined' && Number(localStorage.getItem('strategy_name_char_limit'));
        if (s === 20 || s === 28 || s === 50) return s;
      } catch (e) {}
      return STRATEGY_NAME_CHAR_LIMITS.STANDARD;
    })();

    const smartStandard = generateSmartStrategyName(targetConfig, {
      maxLen: savedLimit,
      style: 'standard',
    });
    const smartDetailed = generateSmartStrategyName(targetConfig, {
      maxLen: savedLimit,
      style: 'detailed',
    });

    const existingNames = new Set((Array.isArray(presets) ? presets : []).map(p => p?.name).filter(Boolean));
    const existingNamesLower = new Set(Array.from(existingNames).map(n => n.trim().toLowerCase()));
    let suggestedName;

    if (presetToCopy) {
      // Cloning an existing preset row: use smart name if unique, otherwise auto-version within char limit
      if (smartStandard && !existingNamesLower.has(smartStandard.trim().toLowerCase())) {
        suggestedName = smartStandard;
      } else if (smartDetailed && !existingNamesLower.has(smartDetailed.trim().toLowerCase())) {
        suggestedName = smartDetailed;
      } else {
        suggestedName = buildUniquePresetName(rawTargetName || smartStandard, existingNames, savedLimit, 'version');
      }
    } else {
      // "Save As" from active editor: if current label is generic, matches loaded preset, or already exists,
      // generate a guaranteed unique name reflecting current parameters
      const isUnchangedLoadedName = loadedPresetName && rawTargetName && rawTargetName.trim().toLowerCase() === loadedPresetName.trim().toLowerCase();
      if (!rawTargetName || isGenericStrategyName(rawTargetName) || isUnchangedLoadedName) {
        if (smartStandard && !existingNamesLower.has(smartStandard.trim().toLowerCase())) {
          suggestedName = smartStandard;
        } else if (smartDetailed && !existingNamesLower.has(smartDetailed.trim().toLowerCase())) {
          suggestedName = smartDetailed;
        } else {
          suggestedName = buildUniquePresetName(smartStandard || rawTargetName, existingNames, savedLimit, 'version');
        }
      } else {
        const sanitized = sanitizeStrategyLabel(rawTargetName, savedLimit).trim();
        suggestedName = existingNamesLower.has(sanitized.toLowerCase())
          ? buildUniquePresetName(sanitized, existingNames, savedLimit, 'version')
          : sanitized;
      }
    }

    const scopeInfo = getWatchlistScopeDescriptor(targetConfig);
    const mode = targetConfig.trading_mode || (targetConfig.paper_mode ? 'paper' : 'live');
    const interval = targetConfig.scan_interval || '1m';
    const risk = targetConfig.risk_pct_per_trade || 1.0;
    const slDesc = formatStopLossDescriptor(targetConfig);
    const tpDesc = formatTakeProfitDescriptor(targetConfig);

    setSaveModalState({
      isOpen: true,
      preset: presetToCopy,
      targetConfig,
      defaultName: suggestedName,
      configSummary: {
        mode: mode ? mode.toUpperCase() : 'PAPER',
        scope: scopeInfo.badge,
        interval,
        risk,
        slText: slDesc.compactText,
        tpText: tpDesc.compactText,
      }
    });
  }, [cfg, loadedPresetName, presets]);

  const handleConfirmSaveAsNew = React.useCallback(async (newName, options = {}) => {
    const overwrite = options?.overwrite === true;
    if (saveModalState.preset) {
      try {
        setIsSaving(true);
        // Preserve only the cloned preset's own variants; never leak unrelated active editor variants
        const sourceVariants = Array.isArray(saveModalState.preset.config?.strategy_variants)
          ? saveModalState.preset.config.strategy_variants.map(v => coerceAndSanitizeConfig(v, true))
          : [];
        const payload = {
          ...coerceAndSanitizeConfig(saveModalState.preset.config, false),
          strategy_label: newName,
          strategy_variants: sourceVariants
        };
        const res = await presetsAPI.save(newName, payload, { overwrite });
        if (res && res.data) {
          const savedPreset = res.data?.preset || res.data;
          setPresets(prev => {
            const safe = Array.isArray(prev) ? prev : [];
            return [...safe.filter(p => p && p.name !== newName), savedPreset].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
          });
          if (!overwrite) {
            recordRecentlyAdded(newName);
            setAddedGroupExpanded(true);
          }
          addAlert({
            level: 'success',
            title: overwrite ? 'Preset Overwritten' : 'Preset Saved',
            message: overwrite ? `Overwrote preset "${newName}" successfully.` : `Created preset "${newName}" successfully.`
          });
        }
      } catch (err) {
        addAlert({
          level: 'error',
          title: err.response?.status === 409 ? 'Preset Already Exists' : 'Save Failed',
          message: formatApiErrorMessage(err, 'Failed to save preset.')
        });
      } finally {
        setIsSaving(false);
      }
    } else {
      await savePreset(newName, { overwrite });
    }
  }, [saveModalState.preset, savePreset, addAlert, recordRecentlyAdded, setAddedGroupExpanded]);

  const duplicatePreset = React.useCallback(async (p) => {
    if (!p?.name) return;
    try {
      setIsSaving(true);
      const existingNames = (Array.isArray(presets) ? presets : []).map(x => x?.name).filter(Boolean);
      const copyName = buildUniquePresetName(p.name, existingNames, 100, 'copy');
      const sourceConfig = coerceAndSanitizeConfig({ ...(p.config || {}), strategy_label: copyName }, false);
      const res = await presetsAPI.save(copyName, sourceConfig, { overwrite: false });
      if (res && res.data) {
        const savedPreset = res.data?.preset || res.data;
        setPresets(prev => {
          const safe = Array.isArray(prev) ? prev : [];
          return [...safe.filter(x => x && x.name !== copyName), savedPreset].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        });
        recordRecentlyAdded(copyName);
        setAddedGroupExpanded(true);
        addAlert({
          level: 'success',
          title: 'Preset Duplicated',
          message: `Created duplicate preset "${copyName}".`
        });
      }
    } catch (err) {
      addAlert({
        level: 'error',
        title: 'Duplicate Failed',
        message: formatApiErrorMessage(err, 'Failed to duplicate preset.')
      });
    } finally {
      setIsSaving(false);
    }
  }, [presets, addAlert]);

  const deletePreset = React.useCallback(async (name) => {
    if (!name) return;
    const rt = runtimeStatusByName.get(name) || resolvePresetRuntimeStatus(name, presetRuntimeContext);
    if (rt && !rt.canDelete) {
      addAlert({
        level: 'warn',
        title: 'Preset Protected',
        message: rt.deleteLockReason || `"${name}" cannot be deleted while active in a running session.`,
      });
      setPresetToDelete(null);
      return;
    }
    try {
      setIsDeleting(true);
      await presetsAPI.delete(name);
      setPresets(prev => (Array.isArray(prev) ? prev.filter(p => p && p.name !== name) : []));
      setSelectedPresetNames(prev => {
        if (!prev.has(name)) return prev;
        const next = new Set(prev);
        next.delete(name);
        return next;
      });

      if (loadedPresetName === name) {
        setLoadedPresetName(null);
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem(engineStorageKey('loaded_preset_name'));
        }
      }
      if (presetName === name) {
        setPresetName('');
      }

      // Prune deleted preset from both active variants and base backup
      updateVariantsList(variants => variants.filter(v => v?.strategy_label !== name));

      addAlert({ level: 'info', title: 'Preset Deleted', message: `"${name}" has been removed from the database.` });
    } catch (e) {
      console.error('[ConfigModal] Error deleting preset:', e);
      addAlert({ level: 'error', title: 'Delete Failed', message: formatApiErrorMessage(e, `Could not remove preset "${name}".`) });
    } finally {
      setIsDeleting(false);
      setPresetToDelete(null);
    }
  }, [addAlert, loadedPresetName, presetName, runtimeStatusByName, presetRuntimeContext, updateVariantsList]);

  const handleClearActiveConfig = React.useCallback(() => {
    suppressDraftSaveRef.current = true;
    hasUserLocalOverrideRef.current = false;
    setEditingVariantIdx(null);
    setBaseConfigBackup(null);
    setSelectedPresetNames(new Set());

    let baseline;
    if (isEdit) {
      baseline = flattenConfig(initialEditingVariantIndex !== null ? baseConfig : initialConfig);
    } else {
      baseline = flattenConfig({
        paper_mode: true,
        global_scanner_enabled: true,
        strategy_label: 'Momentum Strategy',
        strategy_variants: [],
        max_total_risk_pct: CONFIG_LIMITS.MAX_TOTAL_RISK_DEFAULT,
        total_sl_guard_usdt: CONFIG_LIMITS.TOTAL_SL_GUARD_DEFAULT,
        scan_interval: '5m',
        scan_pct_threshold: 2.0,
        scan_lookback: 3,
        scan_min_volume_usdt: 500000,
        scan_mode: 'interval',
        scan_window_duration_sec: 90,
        scan_check_interval_sec: 5,
        entry_side: 'both',
        watchlist_size: CONFIG_LIMITS.WATCHLIST_DEFAULT,
        watchlist_offset: 0,
        discovery_mode: 'abs_change_pct',
        enabled_signals: ['momentum_pct'],
        signal_logic: 'all',
        tp_mode: 'fixed',
        tp_ratio: CONFIG_LIMITS.TP_RATIO_DEFAULT,
        live_rr_sequence: [1, 2, 4],
        exit_rr_sequence: [0, 1, 2],
        sl_type: 'pct',
        sl_distance_pct: CONFIG_LIMITS.SL_DISTANCE_DEFAULT,
        sl_lookback_timeframe: '5m',
        sl_lookback_period: 5,
        sl_include_forming_candle: false,
        sl_min_pct: 0.3,
        sl_max_pct: 3,
        trading_mode: 'paper',
        risk_pct_per_trade: CONFIG_LIMITS.RISK_PER_TRADE_DEFAULT,
        max_open_trades: CONFIG_LIMITS.MAX_OPEN_TRADES_DEFAULT,
        max_trades_per_period: 10,
        trades_period_min: 60,
        max_trades_24h: CONFIG_LIMITS.MAX_TRADES_24H_DEFAULT,
        min_trade_interval_min: CONFIG_LIMITS.MIN_TRADE_INTERVAL_DEFAULT,
        trades_jitter_pct: CONFIG_LIMITS.TRADES_JITTER_DEFAULT,
        release_risk_on_est_pnl_be: false,
        release_risk_est_pnl_mode: 'usdt',
        release_risk_est_pnl_min_usdt: 0,
        release_risk_est_pnl_min_rr: 0,
      });
    }

    setCfg(baseline);
    const matchingSavedBase = isEdit && baseline?.strategy_label && Array.isArray(presets)
      ? presets.find((p) => p?.name === baseline.strategy_label)?.name || null
      : null;
    setLoadedPresetName(matchingSavedBase);
    setPresetName(matchingSavedBase || '');
    setPresetLoaded(Boolean(matchingSavedBase));
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(engineStorageKey('config_draft'));
      sessionStorage.removeItem(engineStorageKey('loaded_preset_name'));
    }
    setHasPendingSessionChanges(false);
    setIsDirty(false);
    setErrors({});
    addAlert({
      level: 'info',
      title: isEdit ? 'Config Reset' : 'Configuration Cleared',
      message: isEdit
        ? 'Active configuration parameters reset back to last saved session state.'
        : 'All variants and customized strategy parameters have been cleared to default baseline.'
    });
  }, [addAlert, isEdit, initialConfig, initialEditingVariantIndex, baseConfig, presets]);

  const getIsolatedActiveExport = React.useCallback(() => {
    if (editingVariantIdx !== null) {
      const baseCanonical = baseConfigBackup ? coerceAndSanitizeConfig(baseConfigBackup, false) : null;
      return buildIsolatedStrategyExport(cfg, {
        label: cfg?.strategy_label || `Variant ${editingVariantIdx + 1}`,
        fallbackBase: baseCanonical,
        includeVariants: false,
      });
    }
    const baseCanonical = buildConfigToSave();
    return buildIsolatedStrategyExport(baseCanonical, {
      label: baseCanonical?.strategy_label || cfg?.strategy_label || 'Momentum Strategy',
      includeVariants: false,
    });
  }, [editingVariantIdx, baseConfigBackup, cfg, buildConfigToSave]);

  const triggerJsonDownload = React.useCallback((payload, filename) => {
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(payload, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", filename);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  }, []);

  const handleExportToFile = React.useCallback(() => {
    try {
      const isolated = getIsolatedActiveExport();
      const isVar = editingVariantIdx !== null;
      const filename = buildExportFilename(isolated.strategy_label, isVar ? 'variant' : 'strategy');
      triggerJsonDownload(isolated, filename);
      addAlert({
        level: 'success',
        title: isVar ? 'Variant Exported' : 'Base Strategy Exported',
        message: isVar
          ? `Exported ONLY variant "${isolated.strategy_label}" to ${filename} (Base & other variants excluded).`
          : `Exported isolated Base strategy "${isolated.strategy_label}" to ${filename}.`,
      });
    } catch (e) {
      console.error('[ConfigModal] Export failed:', e);
      addAlert({ level: 'error', title: 'Export Failed', message: 'Could not export configuration.' });
    }
  }, [getIsolatedActiveExport, editingVariantIdx, triggerJsonDownload, addAlert]);

  const handleExportSessionBundle = React.useCallback(() => {
    try {
      const fullBundle = buildConfigToSave();
      const variantCount = Array.isArray(fullBundle.strategy_variants) ? fullBundle.strategy_variants.length : 0;
      const filename = buildExportFilename(fullBundle.strategy_label, `bundle_${variantCount}v`);
      triggerJsonDownload(fullBundle, filename);
      addAlert({
        level: 'success',
        title: 'Session Bundle Exported',
        message: `Exported Base + ${variantCount} variant(s) to ${filename}.`,
      });
    } catch (e) {
      console.error('[ConfigModal] Bundle export failed:', e);
      addAlert({ level: 'error', title: 'Export Failed', message: 'Could not export session bundle.' });
    }
  }, [buildConfigToSave, triggerJsonDownload, addAlert]);

  const handleCopyActiveToClipboard = React.useCallback(async () => {
    try {
      const isolated = getIsolatedActiveExport();
      const isVar = editingVariantIdx !== null;
      await navigator.clipboard.writeText(JSON.stringify(isolated, null, 2));
      addAlert({
        level: 'success',
        title: isVar ? 'Variant Copied' : 'Base Strategy Copied',
        message: isVar
          ? `Copied ONLY variant "${isolated.strategy_label}" JSON (Base & sibling variants excluded).`
          : `Copied isolated Base strategy "${isolated.strategy_label}" JSON to clipboard.`,
      });
    } catch (e) {
      addAlert({ level: 'error', title: 'Copy Failed', message: 'Unable to write configuration to clipboard.' });
    }
  }, [getIsolatedActiveExport, editingVariantIdx, addAlert]);

  const handleCopyPresetItem = React.useCallback(async (preset, { isVariant = false, liveConfig = null } = {}) => {
    if (!preset) return;
    try {
      const fallbackBase = isVariant
        ? coerceAndSanitizeConfig(baseConfigBackup || cfg, false)
        : null;
      const isolated = buildIsolatedStrategyExport(liveConfig || preset.config, {
        label: preset.name,
        fallbackBase,
        includeVariants: false,
      });
      await navigator.clipboard.writeText(JSON.stringify(isolated, null, 2));
      addAlert({
        level: 'success',
        title: isVariant ? 'Variant Copied' : 'Preset Copied',
        message: `Copied ONLY ${isVariant ? 'variant' : 'preset'} "${preset.name}" JSON (isolated — no Base or other presets included).`,
      });
    } catch (e) {
      addAlert({ level: 'error', title: 'Copy Failed', message: `Unable to copy "${preset.name}" to clipboard.` });
    }
  }, [baseConfigBackup, cfg, addAlert]);

  const handleExportPresetItem = React.useCallback((preset, { isVariant = false, liveConfig = null } = {}) => {
    if (!preset) return;
    try {
      const fallbackBase = isVariant
        ? coerceAndSanitizeConfig(baseConfigBackup || cfg, false)
        : null;
      const isolated = buildIsolatedStrategyExport(liveConfig || preset.config, {
        label: preset.name,
        fallbackBase,
        includeVariants: false,
      });
      const filename = buildExportFilename(preset.name, isVariant ? 'variant' : 'preset');
      triggerJsonDownload(isolated, filename);
      addAlert({
        level: 'success',
        title: isVariant ? 'Variant Exported' : 'Preset Exported',
        message: `Exported ONLY "${preset.name}" to ${filename}.`,
      });
    } catch (e) {
      addAlert({ level: 'error', title: 'Export Failed', message: `Unable to export "${preset.name}".` });
    }
  }, [baseConfigBackup, cfg, triggerJsonDownload, addAlert]);

  const fetchTargetModeExistingNames = React.useCallback(async (modeOption) => {
    if (modeOption?.isCrossEngine && modeOption?.targetEngine) {
      try {
        const res = await presetsAPI.list({ engineMode: modeOption.targetEngine });
        const list = Array.isArray(res?.data) ? res.data : [];
        return list.map(x => x?.name).filter(Boolean);
      } catch {
        return [];
      }
    }
    return (Array.isArray(presets) ? presets : []).map(x => x?.name).filter(Boolean);
  }, [presets]);

  const handleCopyPresetToMode = React.useCallback(async (preset, modeOption, { isVariant = false, liveConfig = null } = {}) => {
    if (!preset || !modeOption?.id) return;
    const modeLabel = formatTradingModeLabel(modeOption.id);
    const engineOpt = modeOption.isCrossEngine ? modeOption.targetEngine : undefined;
    setIsCopyingToMode(true);
    try {
      const existingTargetNames = await fetchTargetModeExistingNames(modeOption);
      const fallbackBase = isVariant
        ? coerceAndSanitizeConfig(baseConfigBackup || cfg, false)
        : null;
      const rawSource = liveConfig || preset.config;
      const canonicalSource = rawSource?.__flattened
        ? coerceAndSanitizeConfig(rawSource, isVariant)
        : rawSource;
      const converted = buildModeConvertedPresetPayload({
        sourceConfig: canonicalSource,
        fallbackBase,
        sourceName: preset.name || canonicalSource?.strategy_label || 'Strategy',
        targetMode: modeOption.id,
        existingTargetNames,
        isCrossEngine: Boolean(modeOption.isCrossEngine),
      });
      const res = await presetsAPI.save(converted.name, converted.config, {
        overwrite: false,
        engineMode: engineOpt,
      });
      if (!modeOption.isCrossEngine && res?.data) {
        const savedPreset = res.data?.preset || res.data;
        setPresets(prev => {
          const safe = Array.isArray(prev) ? prev : [];
          return [...safe.filter(x => x && x.name !== converted.name), savedPreset]
            .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        });
      }
      const kindLabel = isVariant ? 'variant' : 'preset';
      const destinationNote = modeOption.isCrossEngine
        ? ` in ${modeLabel} engine library`
        : ` in ${modeLabel} mode`;
      addAlert({
        level: 'success',
        title: `Copied to ${modeLabel}`,
        message: `Saved ${kindLabel} "${converted.name}"${destinationNote}.`,
      });
    } catch (err) {
      addAlert({
        level: 'error',
        title: `Copy to ${modeLabel} Failed`,
        message: formatApiErrorMessage(err, `Unable to copy "${preset.name}" to ${modeLabel} mode.`),
      });
    } finally {
      setIsCopyingToMode(false);
    }
  }, [fetchTargetModeExistingNames, baseConfigBackup, cfg, addAlert]);

  const handleCopyActiveToMode = React.useCallback(async (modeOption) => {
    if (!modeOption?.id) return;
    const isVar = editingVariantIdx !== null;
    const label = isVar
      ? (cfg.strategy_label || `Variant ${editingVariantIdx + 1}`)
      : (activeBasePresetName || loadedPresetName || cfg.strategy_label || 'Strategy');
    await handleCopyPresetToMode(
      { name: label, config: cfg },
      modeOption,
      { isVariant: isVar, liveConfig: cfg }
    );
  }, [editingVariantIdx, cfg, activeBasePresetName, loadedPresetName, handleCopyPresetToMode]);

  const handleCopySelectedPresetsToMode = React.useCallback(async (modeOption) => {
    if (!modeOption?.id || selectedPresetNames.size === 0) return;
    const modeLabel = formatTradingModeLabel(modeOption.id);
    const engineOpt = modeOption.isCrossEngine ? modeOption.targetEngine : undefined;
    const safePresets = Array.isArray(presets) ? presets : [];
    const selectedItems = safePresets.filter(p => p && p.name && selectedPresetNames.has(p.name));
    if (selectedItems.length === 0) return;

    setIsCopyingToMode(true);
    try {
      const existingTargetNames = await fetchTargetModeExistingNames(modeOption);
      const reservedNames = [...existingTargetNames];
      const fallbackBase = coerceAndSanitizeConfig(baseConfigBackup || cfg, false);

      const prepared = selectedItems.map((p) => {
        const variantIdx = activeVariants.findIndex(v => v?.strategy_label === p.name);
        const isVar = variantIdx !== -1;
        const liveVarCfg = isVar
          ? (editingVariantIdx === variantIdx ? cfg : activeVariants[variantIdx])
          : null;
        const rawSource = liveVarCfg || p.config;
        const canonicalSource = rawSource?.__flattened
          ? coerceAndSanitizeConfig(rawSource, isVar)
          : rawSource;
        const converted = buildModeConvertedPresetPayload({
          sourceConfig: canonicalSource,
          fallbackBase: isVar ? fallbackBase : null,
          sourceName: p.name,
          targetMode: modeOption.id,
          existingTargetNames: reservedNames,
          isCrossEngine: Boolean(modeOption.isCrossEngine),
        });
        reservedNames.push(converted.name);
        return converted;
      });

      const results = await Promise.allSettled(
        prepared.map((item) =>
          presetsAPI.save(item.name, item.config, {
            overwrite: false,
            engineMode: engineOpt,
          })
        )
      );

      const savedItems = [];
      let failedCount = 0;
      let firstError = null;
      results.forEach((r) => {
        if (r.status === 'fulfilled' && r.value?.data) {
          savedItems.push(r.value.data?.preset || r.value.data);
        } else {
          failedCount += 1;
          if (!firstError) firstError = r.reason;
        }
      });

      if (!modeOption.isCrossEngine && savedItems.length > 0) {
        setPresets(prev => {
          const safe = Array.isArray(prev) ? prev : [];
          const savedNames = new Set(savedItems.map(x => x?.name).filter(Boolean));
          return [...safe.filter(x => x && !savedNames.has(x.name)), ...savedItems]
            .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        });
      }

      if (savedItems.length > 0) {
        setSelectedPresetNames(new Set());
        const destinationNote = modeOption.isCrossEngine ? `${modeLabel} engine library` : `${modeLabel} mode`;
        const failNote = failedCount > 0 ? ` (${failedCount} failed)` : '';
        addAlert({
          level: failedCount > 0 ? 'warn' : 'success',
          title: `Copied to ${modeLabel}`,
          message: `Copied ${savedItems.length} preset${savedItems.length === 1 ? '' : 's'} to ${destinationNote}${failNote}.`,
        });
      } else {
        addAlert({
          level: 'error',
          title: `Copy to ${modeLabel} Failed`,
          message: formatApiErrorMessage(firstError, `Could not copy selected presets to ${modeLabel} mode.`),
        });
      }
    } finally {
      setIsCopyingToMode(false);
    }
  }, [selectedPresetNames, presets, fetchTargetModeExistingNames, baseConfigBackup, cfg, activeVariants, editingVariantIdx, addAlert]);

  const getCanonicalCurrentConfig = React.useCallback(() => {
    if (editingVariantIdx !== null) {
      return coerceAndSanitizeConfig(cfg, true);
    }
    return buildConfigToSave();
  }, [editingVariantIdx, cfg, buildConfigToSave]);

  const applyParsedConfig = React.useCallback((parsed, mode = 'auto', options = {}) => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Configuration JSON must be a JSON object.');
    }

    const classified = classifyImportedPayload(parsed);
    const effectiveRaw = classified.kind === 'preset_record' ? classified.config : parsed;

    const effectiveMode = mode === 'auto'
      ? (isLikelyPartialConfigPatch(effectiveRaw) ? 'patch' : 'replace')
      : mode;

    if (effectiveMode === 'patch') {
      const currentCanonical = getCanonicalCurrentConfig();
      const targetStrategyLabel = editingVariantIdx === null
        ? (options.targetStrategyLabel || '__base__')
        : null;
      const analysis = analyzeConfigPatch(currentCanonical, effectiveRaw, {
        allowedKeys: sessionConfigAllowedKeys,
        isVariant: editingVariantIdx !== null,
        targetStrategyLabel,
      });

      if (analysis.error) {
        throw new Error(analysis.error);
      }

      if (analysis.patchedKeyCount === 0) {
        const ignoredMsg = analysis.unknownKeys.length > 0
          ? ` Ignored unknown key(s): ${analysis.unknownKeys.slice(0, 5).join(', ')}.`
          : '';
        throw new Error(`No recognized configuration fields found in patch.${ignoredMsg}`);
      }

      if (identityLocked &&
          String(analysis.mergedConfig.strategy_label || '').trim() !== String(cfg.strategy_label || '').trim()) {
        throw new Error('This strategy identity is locked while the session is active. Edit its parameters without changing its name.');
      }
      const flattened = flattenConfig(analysis.mergedConfig);
      hasUserLocalOverrideRef.current = true;
      suppressDraftSaveRef.current = false;
      setCfg(flattened);
      setIsDirty(true);
      setHasPendingSessionChanges(true);
      validate(flattened);
      if (!isEdit && editingVariantIdx === null) {
        persistDraft(flattened, loadedPresetName);
      }

      const targetNote = analysis.resolvedTarget === 'variant'
        ? ` on variant "${analysis.targetLabel}"`
        : '';
      const variantNote = analysis.resolvedTarget !== 'variant' && analysis.preservedVariantsCount > 0
        ? ` (${analysis.preservedVariantsCount} variant(s) preserved)`
        : '';
      const unknownNote = analysis.unknownKeys.length > 0
        ? ` Ignored ${analysis.unknownKeys.length} unknown key(s): ${analysis.unknownKeys.slice(0, 4).join(', ')}.`
        : '';

      addAlert({
        level: analysis.unknownKeys.length > 0 ? 'warning' : 'success',
        title: options.patchTitle || 'Configuration Patched',
        message: `Merged ${analysis.patchedKeyCount} field(s)${targetNote}${variantNote}.${unknownNote}`,
      });

      return { mode: 'patch', analysis, flattened };
    }

    if (identityLocked) {
      throw new Error('This strategy is locked while the session is active. Use Patch to edit parameters or Add as New Variant.');
    }

    // Safe Replace: strictly strips prototype-pollution keys, preserves sibling variants on Base
    // (unless explicitly opted out), preserves active session mode, and never clobbers Base when editing a variant.
    const currentCanonical = getCanonicalCurrentConfig();
    const safeResult = buildSafeReplacementConfig({
      importedConfig: effectiveRaw,
      currentCfg: editingVariantIdx !== null ? cfg : currentCanonical,
      baseConfigBackup: editingVariantIdx !== null ? (baseConfigBackup || currentCanonical) : null,
      isEditingVariant: editingVariantIdx !== null,
      preserveSessionMode: Boolean(isEdit && sessionActive),
      preserveExistingVariants: options.preserveExistingVariants !== false,
    });
    const flattened = safeResult.flattened;
    hasUserLocalOverrideRef.current = true;
    suppressDraftSaveRef.current = false;
    setCfg(flattened);
    setIsDirty(true);
    setHasPendingSessionChanges(true);
    validate(flattened);

    // Clear stale loadedPresetName when replacing Base with a different strategy so "Update" can never overwrite the old preset
    let nextLoadedName = loadedPresetName;
    if (editingVariantIdx === null) {
      const importedLabel = String(flattened.strategy_label || '').trim();
      if (loadedPresetName && importedLabel.toLowerCase() !== String(loadedPresetName).trim().toLowerCase()) {
        setLoadedPresetName(null);
        nextLoadedName = null;
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.removeItem(engineStorageKey('loaded_preset_name'));
        }
      }
      if (!isEdit) {
        persistDraft(flattened, nextLoadedName);
      }
    }

    const preservedNote = safeResult.preservedVariantsCount > 0
      ? ` (${safeResult.preservedVariantsCount} existing variant(s) preserved)`
      : '';
    addAlert({
      level: 'success',
      title: options.replaceTitle || (editingVariantIdx !== null ? 'Variant Replaced' : 'Base Configuration Replaced'),
      message: `${options.replaceMessage || (editingVariantIdx !== null ? `Updated variant "${flattened.strategy_label || 'Variant'}".` : 'Loaded strategy into Base draft.')}${preservedNote}`,
    });

    return { mode: 'replace', flattened };
  }, [getCanonicalCurrentConfig, editingVariantIdx, cfg, baseConfigBackup, isEdit, sessionActive, identityLocked, validate, persistDraft, loadedPresetName, addAlert]);

  const computeSuggestedImportName = React.useCallback((classified) => {
    const reservedNames = new Set((Array.isArray(presets) ? presets : []).map(p => p?.name).filter(Boolean));
    const rawLabel = String(classified?.suggestedName || 'Imported Strategy').trim() || 'Imported Strategy';
    return buildUniquePresetName(rawLabel, reservedNames, 100, 'imported');
  }, [presets]);

  const openSafeImportOverlay = React.useCallback((rawText = '', { sourceLabel = 'Clipboard', forceMode = null, errorMessage = null } = {}) => {
    setPasteValue(rawText);
    setPasteSourceLabel(sourceLabel);
    setPasteTargetLabel('__base__');
    setPastePreserveVariants(true);

    if (errorMessage) {
      setPasteError(errorMessage);
      setPasteMode(forceMode || 'save_preset');
      setPasteModeManual(Boolean(forceMode));
      setPastePresetName('');
      setShowPasteOverlay(true);
      return;
    }

    if (!rawText || !rawText.trim()) {
      setPasteError(null);
      setPasteMode(forceMode || 'save_preset');
      setPasteModeManual(Boolean(forceMode));
      setPastePresetName('');
      setShowPasteOverlay(true);
      return;
    }

    try {
      const parsed = JSON.parse(rawText);
      if (!rawText.includes('\n') && rawText.trim().length > 80) {
        setPasteValue(JSON.stringify(parsed, null, 2));
      }
      const classified = classifyImportedPayload(parsed);
      if (classified.kind === 'invalid') {
        setPasteError(classified.error || 'Unsupported JSON format.');
        setPasteMode(forceMode || 'save_preset');
        setPasteModeManual(Boolean(forceMode));
        setPastePresetName('');
      } else {
        setPasteError(null);
        const autoMode = classified.kind === 'preset_array'
          ? 'import_library'
          : classified.kind === 'partial_patch'
            ? 'patch'
            : 'save_preset';
        setPasteMode(forceMode || autoMode);
        setPasteModeManual(Boolean(forceMode));
        setPastePresetName(computeSuggestedImportName(classified));
      }
    } catch (err) {
      setPasteError(err.message);
      setPasteMode(forceMode || 'save_preset');
      setPasteModeManual(Boolean(forceMode));
      setPastePresetName('');
    }
    setShowPasteOverlay(true);
  }, [computeSuggestedImportName]);

  const handlePasteActiveFromClipboard = React.useCallback(async () => {
    let text = '';
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) {
        throw new Error('Clipboard API unavailable');
      }
      text = await navigator.clipboard.readText();
    } catch (err) {
      console.warn('[ConfigModal] Direct clipboard read unavailable, opening safe import studio:', err);
      openSafeImportOverlay('', { sourceLabel: 'Clipboard' });
      addAlert({
        level: 'info',
        title: 'Safe Import Studio Opened',
        message: 'Paste your JSON to save as a Preset, add as a Variant, or Patch without overwriting Base.',
      });
      return;
    }

    if (!text || !text.trim()) {
      openSafeImportOverlay('', { sourceLabel: 'Clipboard' });
      addAlert({ level: 'warning', title: 'Clipboard Empty', message: 'Paste JSON manually into the Safe Import Studio.' });
      return;
    }

    // Always open the Safe Import Studio pre-filled so full configs NEVER silently overwrite the active strategy
    openSafeImportOverlay(text, { sourceLabel: 'Clipboard' });
  }, [openSafeImportOverlay, addAlert]);

  const handleFileImport = React.useCallback((e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const rawText = String(event.target.result || '');
        const parsed = JSON.parse(rawText);
        if (Array.isArray(parsed)) {
          const validItems = parsed.filter(item => item && item.name && item.config);
          const reservedNames = new Set((Array.isArray(presets) ? presets : []).map(p => p?.name).filter(Boolean));
          let renamedCount = 0;
          const preparedItems = validItems.map(item => {
            const rawName = String(item.name).trim();
            const safeName = buildUniquePresetName(rawName, reservedNames, 100, 'imported');
            if (safeName.toLowerCase() !== rawName.toLowerCase()) renamedCount += 1;
            reservedNames.add(safeName);
            const sanitizedCfg = coerceAndSanitizeConfig({ ...item.config, strategy_label: safeName }, false);
            return { name: safeName, config: sanitizedCfg };
          });
          const results = await Promise.allSettled(
            preparedItems.map(item => presetsAPI.save(item.name, item.config, { overwrite: false }))
          );
          const importedNames = preparedItems
            .filter((_, idx) => results[idx]?.status === 'fulfilled')
            .map((item) => item.name);
          const importedCount = importedNames.length;
          const failedCount = preparedItems.length - importedCount;
          await fetchPresets();
          if (importedCount > 0) {
            recordRecentlyAdded(importedNames);
            setAddedGroupExpanded(true);
            const renameNote = renamedCount > 0 ? ` (${renamedCount} renamed to avoid overwriting existing presets)` : '';
            addAlert({
              level: failedCount > 0 ? 'warning' : 'success',
              title: 'Presets Imported',
              message: failedCount > 0
                ? `Imported ${importedCount} preset(s); ${failedCount} failed validation.${renameNote}`
                : `Successfully imported ${importedCount} presets into preset library.${renameNote}`
            });
          } else {
            addAlert({ level: 'error', title: 'Import Failed', message: 'No valid presets could be imported from file.' });
          }
        } else {
          // Single strategy / wrapped preset / patch file: open Safe Import Studio so current strategy is never silently overwritten
          openSafeImportOverlay(rawText, { sourceLabel: `File: ${file.name}` });
        }
      } catch (err) {
        console.error('[ConfigModal] File import failed:', err);
        addAlert({ level: 'error', title: 'Import Failed', message: err.message || 'Invalid JSON configuration file.' });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  }, [openSafeImportOverlay, addAlert, fetchPresets, presets, recordRecentlyAdded, setAddedGroupExpanded]);

  const toggleSelectPreset = React.useCallback((name) => {
    setSelectedPresetNames(prev => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);

  const handleSelectAllPresets = React.useCallback(() => {
    const visibleList = Array.isArray(filteredPresets) && filteredPresets.length > 0
      ? filteredPresets
      : (Array.isArray(presets) ? presets : []);
    const visibleNames = visibleList.filter(p => p && p.name).map(p => p.name);
    if (visibleNames.length === 0) return;

    const everyVisibleSelected = visibleNames.every((name) => selectedPresetNames.has(name));
    if (everyVisibleSelected) {
      setSelectedPresetNames((prev) => {
        const next = new Set(prev);
        visibleNames.forEach((name) => next.delete(name));
        return next;
      });
    } else {
      setSelectedPresetNames((prev) => {
        const next = new Set(prev);
        visibleNames.forEach((name) => next.add(name));
        return next;
      });
    }
  }, [filteredPresets, presets, selectedPresetNames]);

  const handleCopySelectedPresets = React.useCallback(async () => {
    const safePresets = Array.isArray(presets) ? presets : [];
    const selected = safePresets
      .filter(p => p && p.name && selectedPresetNames.has(p.name))
      .map(p => buildIsolatedPresetRecord(p, { includeOwnVariants: false }));
    if (selected.length === 0) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(selected, null, 2));
      addAlert({ level: 'success', title: 'Copied Selected Presets', message: `Copied ${selected.length} isolated preset(s) to clipboard.` });
    } catch (e) {
      addAlert({ level: 'error', title: 'Copy Failed', message: 'Failed to write selected presets to clipboard.' });
    }
  }, [presets, selectedPresetNames, addAlert]);

  const handleExportSelectedPresets = React.useCallback(() => {
    const safePresets = Array.isArray(presets) ? presets : [];
    const selected = safePresets
      .filter(p => p && p.name && selectedPresetNames.has(p.name))
      .map(p => buildIsolatedPresetRecord(p, { includeOwnVariants: false }));
    if (selected.length === 0) return;
    try {
      const filename = selected.length === 1
        ? buildExportFilename(selected[0].name, 'preset')
        : `selected_presets_export_${selected.length}.json`;
      triggerJsonDownload(selected.length === 1 ? selected[0].config : selected, filename);
      addAlert({ level: 'success', title: 'Export Successful', message: `Exported ${selected.length} isolated preset(s) to ${filename}.` });
    } catch (e) {
      addAlert({ level: 'error', title: 'Export Failed', message: 'Failed to export selected presets.' });
    }
  }, [presets, selectedPresetNames, triggerJsonDownload, addAlert]);

  const handleDeleteSelectedPresets = React.useCallback(() => {
    const { deletable, blocked } = partitionSelectedPresetsForDeletion(selectedPresetNames, runtimeStatusByName);
    if (deletable.length === 0) {
      if (blocked.length > 0) {
        addAlert({
          level: 'warn',
          title: 'Presets Protected',
          message: blocked.length === 1
            ? blocked[0].reason
            : `All ${blocked.length} selected presets are running or protected. Stop or pause/remove them first.`,
        });
      }
      return;
    }
    setBulkDeleteConfirmState({ names: deletable, skipped: blocked });
  }, [selectedPresetNames, runtimeStatusByName, addAlert]);

  const confirmDeleteSelectedPresets = React.useCallback(async () => {
    const names = bulkDeleteConfirmState?.names || [];
    const skipped = bulkDeleteConfirmState?.skipped || [];
    if (names.length === 0) {
      setBulkDeleteConfirmState(null);
      return;
    }
    try {
      setIsDeleting(true);
      const results = await Promise.allSettled(names.map(name => presetsAPI.delete(name)));
      const deletedSet = new Set(names.filter((_, idx) => results[idx].status === 'fulfilled'));
      const failedCount = names.length - deletedSet.size;

      if (deletedSet.size > 0) {
        setPresets(prev => (Array.isArray(prev) ? prev.filter(p => p && !deletedSet.has(p.name)) : []));
        if (loadedPresetName && deletedSet.has(loadedPresetName)) {
          setLoadedPresetName(null);
          if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(engineStorageKey('loaded_preset_name'));
        }
        if (presetName && deletedSet.has(presetName)) {
          setPresetName('');
        }
        updateVariantsList(variants => variants.filter(v => !deletedSet.has(v?.strategy_label)));
      }
      setSelectedPresetNames(prev => {
        const next = new Set(prev);
        deletedSet.forEach((n) => next.delete(n));
        return next;
      });

      const skippedNote = skipped.length > 0 ? ` (${skipped.length} protected preset${skipped.length === 1 ? '' : 's'} kept)` : '';
      if (failedCount === 0) {
        addAlert({ level: 'success', title: 'Presets Deleted', message: `Deleted ${deletedSet.size} preset${deletedSet.size === 1 ? '' : 's'}${skippedNote}.` });
      } else if (deletedSet.size > 0) {
        addAlert({ level: 'warning', title: 'Partial Delete', message: `Deleted ${deletedSet.size} preset(s); ${failedCount} failed${skippedNote}.` });
      } else {
        addAlert({ level: 'error', title: 'Delete Failed', message: 'Failed to delete selected presets.' });
      }
    } catch (e) {
      addAlert({ level: 'error', title: 'Delete Failed', message: 'Failed to delete selected presets.' });
    } finally {
      setIsDeleting(false);
      setBulkDeleteConfirmState(null);
    }
  }, [bulkDeleteConfirmState, loadedPresetName, presetName, updateVariantsList, addAlert]);

  const openPatchOverlay = React.useCallback(() => {
    openSafeImportOverlay('', { sourceLabel: 'Manual JSON', forceMode: 'patch' });
  }, [openSafeImportOverlay]);

  const handlePasteConfig = React.useCallback(async () => {
    let text = '';
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) {
        throw new Error('Clipboard API is not supported in this browser environment.');
      }
      text = await navigator.clipboard.readText();
    } catch (err) {
      console.warn('[ConfigModal] Direct clipboard reading blocked by browser permissions or context:', err);
      openSafeImportOverlay('', { sourceLabel: 'Clipboard' });
      addAlert({
        level: 'info',
        title: 'Safe Import Studio Opened',
        message: 'Paste JSON manually to save as Preset, add as Variant, Patch, or Replace safely.',
      });
      return;
    }

    if (!text || !text.trim()) {
      openSafeImportOverlay('', { sourceLabel: 'Clipboard' });
      addAlert({ level: 'warn', title: 'Clipboard Empty', message: 'Paste JSON manually into the Safe Import Studio.' });
      return;
    }

    openSafeImportOverlay(text, { sourceLabel: 'Clipboard' });
  }, [openSafeImportOverlay, addAlert]);

  const handlePasteAreaChange = React.useCallback((val) => {
    setPasteValue(val);
    if (!val.trim()) {
      setPasteError(null);
      return;
    }
    try {
      const parsed = JSON.parse(val);
      const classified = classifyImportedPayload(parsed);
      if (classified.kind === 'invalid') {
        setPasteError(classified.error || 'Configuration JSON must be a JSON object or preset array.');
        return;
      }
      setPasteError(null);
      if (classified.kind !== 'partial_patch' && classified.kind !== 'preset_array') {
        setPastePresetName(prev => prev || computeSuggestedImportName(classified));
      }
      if (!pasteModeManual) {
        if (classified.kind === 'preset_array') setPasteMode('import_library');
        else if (classified.kind === 'partial_patch') setPasteMode('patch');
        else setPasteMode('save_preset');
      } else if (classified.kind === 'preset_array') {
        setPasteMode('import_library');
      }
    } catch (err) {
      setPasteError(err.message);
    }
  }, [pasteModeManual, computeSuggestedImportName]);

  const pastePreview = useMemo(() => {
    if (!showPasteOverlay || !pasteValue.trim() || pasteError) return null;
    try {
      const parsed = JSON.parse(pasteValue);
      const classified = classifyImportedPayload(parsed);
      if (classified.kind === 'invalid') return null;

      if (classified.kind === 'preset_array') {
        return { parsed, classified, analysis: null };
      }

      const effectiveObj = classified.kind === 'preset_record' ? classified.config : parsed;
      const currentCanonical = getCanonicalCurrentConfig();
      const analysis = analyzeConfigPatch(currentCanonical, effectiveObj, {
        allowedKeys: sessionConfigAllowedKeys,
        isVariant: editingVariantIdx !== null,
        targetStrategyLabel: editingVariantIdx === null ? pasteTargetLabel : null,
      });
      return { parsed, classified, effectiveObj, analysis };
    } catch {
      return null;
    }
  }, [showPasteOverlay, pasteValue, pasteError, getCanonicalCurrentConfig, editingVariantIdx, pasteTargetLabel]);

  const handleExecuteSafePasteAction = React.useCallback(async () => {
    if (!pastePreview) return;
    const { classified, effectiveObj } = pastePreview;

    // 1. Preset Array -> Save all to library with overwrite: false
    if (classified.kind === 'preset_array' || pasteMode === 'import_library') {
      const validItems = Array.isArray(classified.items) ? classified.items : [];
      if (validItems.length === 0) {
        setPasteError('No valid preset records found in JSON array.');
        return;
      }
      setIsImportingSafeAction(true);
      try {
        const reservedNames = new Set((Array.isArray(presets) ? presets : []).map(p => p?.name).filter(Boolean));
        let renamedCount = 0;
        const prepared = validItems.map((item) => {
          const rawName = String(item.name || 'Imported Preset').trim();
          const safeName = buildUniquePresetName(rawName, reservedNames, 100, 'imported');
          if (safeName.toLowerCase() !== rawName.toLowerCase()) renamedCount += 1;
          reservedNames.add(safeName);
          const sanitized = buildIsolatedStrategyExport(item.config, { label: safeName, includeVariants: false });
          return { name: safeName, config: sanitized };
        });
        const results = await Promise.allSettled(
          prepared.map(item => presetsAPI.save(item.name, item.config, { overwrite: false }))
        );
        const importedNames = prepared
          .filter((_, idx) => results[idx]?.status === 'fulfilled')
          .map((item) => item.name);
        const importedCount = importedNames.length;
        const firstRejected = results.find(r => r.status === 'rejected');
        await fetchPresets();
        const renameNote = renamedCount > 0 ? ` (${renamedCount} renamed to avoid overwriting existing presets)` : '';
        const failReason = firstRejected ? formatApiErrorMessage(firstRejected.reason, 'Could not import presets.') : 'Could not import presets.';
        addAlert({
          level: importedCount > 0 ? 'success' : 'error',
          title: importedCount > 0 ? 'Imported to Preset Library' : 'Import Failed',
          message: importedCount > 0
            ? `Saved ${importedCount} preset(s) safely without touching your active strategy${renameNote}.`
            : failReason,
        });
        if (importedCount > 0) {
          recordRecentlyAdded(importedNames);
          setAddedGroupExpanded(true);
          setShowPasteOverlay(false);
          setPasteValue('');
          setPasteError(null);
        } else {
          setPasteError(failReason);
        }
      } finally {
        setIsImportingSafeAction(false);
      }
      return;
    }

    // 2. Save as New Preset (SAFE non-destructive default — zero touch to active Base/Variants)
    if (pasteMode === 'save_preset') {
      const reservedNames = new Set((Array.isArray(presets) ? presets : []).map(p => p?.name).filter(Boolean));
      const requestedName = String(pastePresetName || classified.suggestedName || 'Imported Strategy').trim() || 'Imported Strategy';
      const safeName = buildUniquePresetName(requestedName, reservedNames, 100, 'imported');
      const isolatedCfg = buildIsolatedStrategyExport(effectiveObj, {
        label: safeName,
        includeVariants: false,
      });
      setIsImportingSafeAction(true);
      try {
        await presetsAPI.save(safeName, isolatedCfg, { overwrite: false });
        await fetchPresets();
        recordRecentlyAdded(safeName);
        setAddedGroupExpanded(true);
        addAlert({
          level: 'success',
          title: 'Saved as New Preset',
          message: `Saved "${safeName}" to your Preset Library. Your current active strategy was not modified.`,
        });
        setShowPasteOverlay(false);
        setPasteValue('');
        setPasteError(null);
      } catch (err) {
        const msg = formatApiErrorMessage(err, 'Failed to save imported preset.');
        setPasteError(msg);
      } finally {
        setIsImportingSafeAction(false);
      }
      return;
    }

    // 3. Add as New Variant (SAFE — appends to strategy_variants without touching Base or sibling variants)
    if (pasteMode === 'add_variant') {
      const existingLabels = new Set([
        String(editingVariantIdx !== null ? (baseConfigBackup?.strategy_label || '') : (cfg?.strategy_label || '')).trim(),
        ...activeVariants.map(v => String(v?.strategy_label || '').trim()),
      ].filter(Boolean));
      const requestedName = String(pastePresetName || classified.suggestedName || 'Imported Variant').trim() || 'Imported Variant';
      const safeLabel = buildUniquePresetName(requestedName, existingLabels, 100, 'variant');

      if (activeVariants.length >= CONFIG_LIMITS.MAX_VARIANTS) {
        setPasteError(`Variant limit reached (${CONFIG_LIMITS.MAX_VARIANTS}). Remove a variant first or choose Save as Preset.`);
        return;
      }

      const isolatedVariant = buildIsolatedStrategyExport(effectiveObj, {
        label: safeLabel,
        includeVariants: false,
      });
      updateVariantsList(prev => [...prev, isolatedVariant]);
      setIsDirty(true);
      setHasPendingSessionChanges(true);
      addAlert({
        level: 'success',
        title: 'Added as New Variant',
        message: `Staged "${safeLabel}" as a new strategy variant. Your Base strategy and sibling variants were untouched.`,
      });
      setShowPasteOverlay(false);
      setPasteValue('');
      setPasteError(null);
      return;
    }

    // 4. Patch (Merge) or explicit Replace All
    try {
      applyParsedConfig(effectiveObj, pasteMode, {
        targetStrategyLabel: pasteTargetLabel,
        preserveExistingVariants: pastePreserveVariants,
        patchTitle: 'Patch Applied',
        replaceTitle: editingVariantIdx !== null ? 'Variant Replaced' : 'Base Configuration Replaced',
        replaceMessage: editingVariantIdx !== null
          ? `Replaced active variant "${cfg.strategy_label || 'Variant'}".`
          : 'Loaded strategy into Base configuration.',
      });
      setShowPasteOverlay(false);
      setPasteValue('');
      setPasteError(null);
    } catch (err) {
      setPasteError(err.message);
    }
  }, [
    pastePreview,
    pasteMode,
    pastePresetName,
    pasteTargetLabel,
    pastePreserveVariants,
    presets,
    fetchPresets,
    recordRecentlyUsed,
    editingVariantIdx,
    baseConfigBackup,
    cfg,
    activeVariants,
    updateVariantsList,
    applyParsedConfig,
    addAlert,
  ]);

  const handlePatchAndSaveLive = React.useCallback(async () => {
    if (!isEdit || !strategyId || !pastePreview?.analysis) return;
    const { analysis } = pastePreview;
    if (analysis.error || analysis.patchedKeyCount === 0) return;

    const targetStrategyLabel =
      editingVariantIdx !== null
        ? cfg.strategy_label
        : pasteTargetLabel !== '__base__'
          ? pasteTargetLabel
          : undefined;

    setIsPatchingLive(true);
    try {
      const res = await sessionAPI.patch(strategyId, analysis.validPatch, {
        targetStrategyLabel,
      });
      const authoritativeConfig = res?.data?.config || analysis.mergedConfig;
      updateConfig(authoritativeConfig);

      if (editingVariantIdx !== null) {
        const updatedVariants = Array.isArray(authoritativeConfig?.strategy_variants)
          ? authoritativeConfig.strategy_variants
          : [];
        const matchedVariant =
          updatedVariants[editingVariantIdx] ||
          updatedVariants.find(v => v?.strategy_label === cfg.strategy_label) ||
          analysis.mergedConfig;
        const flattenedVariant = flattenConfig(matchedVariant);
        setCfg(flattenedVariant);
        setBaseConfigBackup(flattenConfig(authoritativeConfig));
        validate(flattenedVariant);
      } else {
        const flattenedRoot = flattenConfig(authoritativeConfig);
        setCfg(flattenedRoot);
        validate(flattenedRoot);
      }

      hasUserLocalOverrideRef.current = false;
      setHasPendingSessionChanges(false);
      setIsDirty(false);
      addAlert({
        level: 'success',
        title: 'Live Patch Applied',
        message: `Patched ${analysis.patchedKeyCount} field(s)${targetStrategyLabel ? ` on "${targetStrategyLabel}"` : ''} and saved live.`,
      });
      setShowPasteOverlay(false);
      setPasteValue('');
      setPasteError(null);
    } catch (err) {
      const msg = formatApiErrorMessage(err, 'Failed to apply live configuration patch');
      setPasteError(msg);
      addAlert({
        level: 'error',
        title: 'Live Patch Failed',
        message: msg,
      });
    } finally {
      setIsPatchingLive(false);
    }
  }, [isEdit, strategyId, pastePreview, editingVariantIdx, cfg.strategy_label, pasteTargetLabel, updateConfig, validate, addAlert]);

  const toggleVariant = React.useCallback((e, p) => {
    e.stopPropagation();

    // Guard 1: Prevent adding the current active base strategy as a variant of itself
    const currentBaseLabel = activeBasePresetName;
    if (String(p.name || '').trim().toLowerCase() === String(currentBaseLabel || '').trim().toLowerCase()) {
      addAlert({
        level: 'warn',
        title: 'Action Blocked',
        message: `"${p.name}" is currently loaded as the base strategy and cannot be added as a variant of itself.`
      });
      return;
    }

    const runtime = runtimeStatusByName.get(p.name) || resolvePresetRuntimeStatus(p.name, presetRuntimeContext);
    if (runtime?.isRunningBase) {
      addAlert({
        level: 'warn',
        title: 'Base Strategy Locked',
        message: 'The active base must remain the base strategy until the session is stopped.'
      });
      return;
    }
    const exists = activeVariants.some((v) => v?.strategy_label === p.name);
    if (!exists && activeVariants.some(v => String(v?.strategy_label || '').trim().toLowerCase() === String(p.name || '').trim().toLowerCase())) {
      addAlert({ level: 'warn', title: 'Duplicate Strategy Label', message: 'A variant already uses this strategy name.' });
      return;
    }
    if (exists) {
      const rt = runtime;
      if (rt && !rt.canRemoveVariant) {
        addAlert({
          level: 'warn',
          title: 'Variant Locked',
          message: rt.removeLockReason || `"${p.name}" is currently running and cannot be removed until paused.`
        });
        return;
      }
    } else if (activeVariants.length >= CONFIG_LIMITS.MAX_VARIANTS) {
      addAlert({
        level: 'warn',
        title: 'Limit Reached',
        message: `Maximum of ${CONFIG_LIMITS.MAX_VARIANTS} strategy variants allowed.`
      });
      return;
    }

    if (!exists) {
      recordRecentlyUsed(p.name);
    }
    updateVariantsList(variants => exists
      ? variants.filter((v) => v?.strategy_label !== p.name)
      : [...variants, coerceAndSanitizeConfig({ ...p.config, strategy_label: p.name }, true)]);
  }, [activeVariants, activeBasePresetName, runtimeStatusByName, presetRuntimeContext, updateVariantsList, addAlert, recordRecentlyUsed]);

  const clearAllVariants = React.useCallback(() => {
    const count = activeVariants.length;
    if (count === 0) return;

    const keptProtected = [];
    const removable = [];
    for (const v of activeVariants) {
      const lbl = v?.strategy_label;
      const rt = lbl ? (runtimeStatusByName.get(lbl) || resolvePresetRuntimeStatus(lbl, presetRuntimeContext)) : null;
      if (rt && !rt.canRemoveVariant) {
        keptProtected.push(v);
      } else {
        removable.push(v);
      }
    }

    if (removable.length === 0) {
      addAlert({
        level: 'warn',
        title: 'Variants Protected',
        message: `All ${keptProtected.length} active variant${keptProtected.length === 1 ? ' is' : 's are'} currently running or holding open trades. Pause or close trades first.`
      });
      return;
    }

    updateVariantsList(() => keptProtected);
    addAlert({
      level: 'info',
      title: keptProtected.length > 0 ? 'Removable Variants Cleared' : 'Variants Cleared',
      message: keptProtected.length > 0
        ? `Removed ${removable.length} paused/draft variant${removable.length === 1 ? '' : 's'}; kept ${keptProtected.length} running/protected variant${keptProtected.length === 1 ? '' : 's'}.`
        : `Removed ${removable.length} strategy variant${removable.length === 1 ? '' : 's'} from active orchestration.`
    });
  }, [activeVariants, runtimeStatusByName, presetRuntimeContext, updateVariantsList, addAlert]);

  const currentModeBalance = cfg.trading_mode === 'paper' ? (cfg.paper_starting_balance || 10000) : cfg.trading_mode === 'testnet' ? (cfg.testnet_starting_balance || 0) : (cfg.live_starting_balance || 0);
  const riskAmount = (currentModeBalance * ((cfg.risk_pct_per_trade || 0) / 100))
  const sequence = useMemo(() => {
    const l = Array.isArray(cfg.live_rr_sequence) ? cfg.live_rr_sequence : [];
    const ex = Array.isArray(cfg.exit_rr_sequence) ? cfg.exit_rr_sequence : [];
    return l.map((t, i) => [t, ex[i] ?? 0]);
  }, [cfg.live_rr_sequence, cfg.exit_rr_sequence])

  const handleSortMilestones = React.useCallback(() => {
    const l = Array.isArray(cfg.live_rr_sequence) ? cfg.live_rr_sequence : [];
    const ex = Array.isArray(cfg.exit_rr_sequence) ? cfg.exit_rr_sequence : [];

    // Pair them up, sort by trigger ascending, then unpack
    const pairs = l.map((trigger, idx) => ({
      trigger: Number(trigger || 0),
      exit: Number(ex[idx] || 0)
    }));

    pairs.sort((a, b) => a.trigger - b.trigger);

    const sortedLive = pairs.map(p => p.trigger);
    const sortedExit = pairs.map(p => p.exit);

    setCfg(prev => ({
      ...prev,
      live_rr_sequence: sortedLive,
      exit_rr_sequence: sortedExit
    }));
  }, [cfg.live_rr_sequence, cfg.exit_rr_sequence, setCfg]);

  const renderField = React.useCallback((label, key, type = 'number', opts = null, attrs = {}) => (
    <ConfigField
      label={label}
      id={`config-${key}`}
      name={key}
      key={key}
      type={type}
      value={cfg[key]}
      onChange={setField}
      error={errors[key]}
      warning={errors[`${key}_warn`]}
      opts={opts}
      attrs={{ ...attrs, onFocus: handleInputFocus }}
    />
  ), [cfg, errors, setField, handleInputFocus]);

  return (
    <div
      ref={modalRef}
      tabIndex={-1}
      style={{
        ...(vvHeight ? { height: `${vvHeight}px`, maxHeight: `${vvHeight}px` } : {}),
        ...(vvOffsetTop > 0 ? { transform: `translateY(${vvOffsetTop}px)` } : {})
      }}
      className="signal-stack-editor flex flex-col flex-1 min-h-0 h-full bg-surface text-text overflow-hidden relative outline-none"
    >
      <div className="relative z-40 bg-surface border-b border-border shrink-0">
        <div className="px-2.5 sm:px-4 py-0.5 sm:py-1 flex justify-between items-center relative z-20">
          <div className="min-w-0 flex-1 mr-2">
             <div className="text-xs sm:text-sm font-black tracking-tight flex items-start sm:items-center gap-1.5 min-w-0 sm:uppercase">
               <span data-testid="config-strategy-name" className="strategy-name truncate min-w-0 leading-snug">
                 {editingVariantIdx !== null
                   ? `Variant #${editingVariantIdx + 1}: ${cfg.strategy_label || 'Variant'}`
                   : (activeBasePresetName || 'Configure Engine')}
               </span>
               {editingVariantIdx !== null ? (
                 <span className="text-[8.5px] px-1.5 py-0.5 rounded font-black tracking-widest uppercase bg-accent/20 text-accent border border-accent/40 shrink-0 flex items-center gap-1">
                   <Layers size={9} /> V{editingVariantIdx + 1}
                 </span>
               ) : loadedPresetName ? (
                 <span className={cn(
                   "text-[8.5px] px-1.5 py-0.5 rounded font-black tracking-widest uppercase border shrink-0 hidden sm:inline-flex",
                   isDirty
                     ? "bg-amber/15 border-amber/40 text-amber"
                     : "bg-accent/15 border-accent/40 text-accent"
                 )}>
                   {isDirty ? "Modified" : "Preset"}
                 </span>
               ) : (
                 <span className="text-[8.5px] px-1.5 py-0.5 rounded font-black tracking-widest uppercase bg-surface border border-border text-dim shrink-0 hidden sm:inline-flex">
                   Draft
                 </span>
               )}
               {(isDirty || hasPendingSessionChanges) && <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse shrink-0" />}
               <InfoHelpButton
                 open={!!expandedHelpMap.header_status}
                 onToggle={() => toggleHelpKey('header_status')}
                 label="Configuration Status"
               />
             </div>
             {expandedHelpMap.header_status && (
               <InfoDropdownBox className="mt-1">
                 {editingVariantIdx !== null
                   ? `Base Preserved: ${baseConfigBackup?.strategy_label || loadedPresetName || 'Main Strategy'}`
                   : showResumingFeedback
                     ? 'Resuming Feed...'
                     : (isDirty || hasPendingSessionChanges)
                       ? `Unsaved Changes · ${loadedPresetName ? `Preset: "${loadedPresetName}"` : (cfg.strategy_label || 'Orchestration Center')}`
                       : `Strategy Synced · ${loadedPresetName ? `Preset: "${loadedPresetName}"` : (cfg.strategy_label || 'Orchestration Center')}`}
               </InfoDropdownBox>
             )}
          </div>
          <Tooltip content="Close Configuration">
            <button type="button" onClick={onClose} aria-label="Close Configuration" className="min-h-[30px] min-w-[30px] sm:min-h-[32px] sm:min-w-[32px] flex items-center justify-center hover:bg-white/5 rounded-lg transition-colors shrink-0 cursor-pointer"><X size={15} className="text-dim" /></button>
          </Tooltip>
        </div>
        <SectionTabs section={section} onSectionChange={handleSectionChange} errors={errors} />

        {/* Ultra-Dense, High-Clarity Sub-Header Ribbon across tabs (auto-collapses while keyboard is active) */}
        {!isInputFocused && (
          editingVariantIdx !== null ? (
            <div className="px-3 sm:px-4 py-1 bg-accent/10 border-t border-b border-accent/25 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-xs transition-all relative z-30 animate-in fade-in duration-150">
              {/* The complete variant name is already in the mobile heading. */}
              <div className="hidden sm:flex items-center gap-1.5 min-w-0 flex-1">
                <span className="p-0.5 rounded bg-accent/20 text-accent shrink-0">
                  <Layers size={11} />
                </span>
                <span className="text-[10px] font-black uppercase text-accent bg-accent/20 px-1.5 py-0.2 rounded border border-accent/30 shrink-0">
                  V{editingVariantIdx + 1}
                </span>
                <span
                  className="font-mono font-bold text-xs truncate text-white min-w-0 flex-1"
                  title={cfg.strategy_label || `Variant #${editingVariantIdx + 1}`}
                >
                  {cfg.strategy_label || `Variant #${editingVariantIdx + 1}`}
                </span>
                {isDirty && (
                  <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.2 rounded bg-amber/20 text-amber border border-amber/30 shrink-0">
                    Modified
                  </span>
                )}
                <span className="text-[9px] px-1.5 py-0.2 rounded font-bold bg-accent/15 text-accent/80 border border-accent/30 shrink-0 hidden md:inline">
                  Base Safe
                </span>
              </div>

              {/* Keep every action reachable even when Update is present. */}
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-1 w-full sm:w-auto min-w-0 sm:shrink-0 sm:ml-auto">
                {isDirty && presets.some(p => p.name === cfg.strategy_label) && (
                  <button
                    type="button"
                    onClick={() => savePreset(cfg.strategy_label)}
                    disabled={isSaving}
                    className="px-2 py-1 rounded-lg text-[11px] font-bold bg-accent text-white hover:bg-accent/90 transition-all flex items-center gap-1 cursor-pointer shadow-xs active:scale-95 shrink-0"
                    title={`Update preset "${cfg.strategy_label}" in database`}
                  >
                    <RefreshCw size={10} className={cn(isSaving && "animate-spin")} />
                    <span>Update</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={saveVariantChanges}
                  className="px-2 py-1 rounded-lg text-[11px] font-bold bg-accent hover:bg-accent text-white shadow-xs flex items-center gap-1 transition-all cursor-pointer active:scale-95 shrink-0"
                  title="Save changes to this variant in active session"
                >
                  <Check size={10} />
                  <span>Stage variant</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenSaveAsNew(null)}
                  className="px-2 py-1 rounded-lg text-[11px] font-bold text-text hover:text-white border border-accent/30 hover:bg-white/5 transition-colors cursor-pointer shrink-0 inline-flex items-center gap-1"
                  title="Save this variant as a new preset in library"
                >
                  Save As
                </button>
                <CopyToModeControl
                  size="xs"
                  targetModes={getAvailableCopyTargetModes({
                    currentMode: normalizeTradingMode(cfg),
                    isDualEngine: dualEngineEnabled,
                    activeEngine: selectedEngine,
                  })}
                  onCopyToMode={handleCopyActiveToMode}
                  loading={isCopyingToMode}
                  labelPrefix="Copy →"
                  menuLabel="Copy → mode"
                  testId="variant-ribbon-copy-to-mode"
                />
                <button
                  type="button"
                  onClick={promoteVariantToBase}
                  disabled={sessionActive}
                  className="px-2 py-1 rounded-lg text-[10px] font-medium text-accent hover:text-white border border-accent/30 hover:bg-white/5 transition-colors cursor-pointer hidden lg:inline-flex shrink-0"
                  title={sessionActive ? 'Base is locked until the session stops' : 'Make this variant your main base strategy'}
                >
                  Promote
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    exitVariantEditing();
                  }}
                  className="px-2 py-1 rounded-lg text-[11px] font-medium text-dim hover:text-text hover:bg-white/5 transition-colors cursor-pointer shrink-0"
                  title="Exit variant editing and return to base"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            section !== 'presets' && (
              <div className={cn(
                "px-3 sm:px-4 py-0.5 sm:py-1 border-t border-b flex-wrap sm:flex-nowrap items-center justify-between gap-2 text-xs relative z-30",
                isDirty
                  ? "flex bg-amber/10 border-amber/30 text-amber"
                  : "flex bg-surface border-border/60 text-text/90"
              )}>
                {/* Only show the repeated name on desktop; keep generated draft names on mobile. */}
                <div className={cn("items-center gap-1.5 min-w-0 flex-1", (loadedPresetName || cfg.strategy_label) ? "hidden sm:flex" : "flex")}>
                  <span className={cn(
                    "w-2 h-2 rounded-full shrink-0",
                    isDirty ? "bg-amber animate-pulse" : "bg-accent"
                  )} />
                  <span
                    className="font-mono font-bold text-[11px] sm:text-xs truncate strategy-name text-text min-w-0 flex-1"
                    title={loadedPresetName || cfg.strategy_label || generatedPresetName || 'Draft Strategy'}
                  >
                    {loadedPresetName || cfg.strategy_label || generatedPresetName || 'Draft Strategy'}
                  </span>
                  {loadedPresetName ? (
                    isDirty ? (
                      <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.2 rounded bg-amber/20 text-amber border border-amber/30 shrink-0">
                        Modified
                      </span>
                    ) : (
                      <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.2 rounded bg-green/10 text-green border border-green/30 shrink-0 flex items-center gap-1">
                        <Check size={9} /> Synced
                      </span>
                    )
                  ) : (
                    <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.2 rounded bg-white/5 text-dim border border-border/60 shrink-0">
                      Draft
                    </span>
                  )}
                </div>

                {/* Right: Quick Update and Save As Actions */}
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-1 shrink-0 ml-auto">
                  {isDirty && (
                    <button
                      type="button"
                      onClick={() => {
                        const currentLabel = (cfg.strategy_label || '').trim();
                        const hasRenamedAwayFromLoaded = Boolean(
                          loadedPresetName &&
                          currentLabel &&
                          !isGenericStrategyName(currentLabel) &&
                          currentLabel.toLowerCase() !== loadedPresetName.trim().toLowerCase()
                        );
                        if (hasRenamedAwayFromLoaded) {
                          handleOpenSaveAsNew(null);
                          return;
                        }
                        if (loadedPresetName) {
                          savePreset(loadedPresetName, { overwrite: true });
                        } else if (currentLabel && !isGenericStrategyName(currentLabel)) {
                          const existsAlready = (Array.isArray(presets) ? presets : []).some(
                            p => p?.name && p.name.trim().toLowerCase() === currentLabel.toLowerCase()
                          );
                          if (existsAlready) {
                            handleOpenSaveAsNew(null);
                          } else {
                            savePreset(currentLabel, { overwrite: false });
                          }
                        } else {
                          handleOpenSaveAsNew(null);
                        }
                      }}
                      disabled={isSaving}
                      className="px-2 py-1 rounded-lg text-[11px] font-bold bg-accent text-white hover:bg-accent/90 transition-all flex items-center gap-1 cursor-pointer shadow-xs active:scale-95 shrink-0"
                      title={loadedPresetName ? `Update preset "${loadedPresetName}" in database` : 'Save strategy preset'}
                    >
                      <RefreshCw size={10} className={cn(isSaving && "animate-spin")} />
                      <span>Update</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleOpenSaveAsNew(null)}
                    className="min-h-8 sm:min-h-0 px-2 py-1 rounded-lg text-[11px] font-bold text-dim hover:text-accent border border-border/60 hover:border-accent/40 hover:bg-white/5 transition-colors cursor-pointer shrink-0 inline-flex items-center gap-1"
                    title="Save configuration as a new preset in library"
                  >
                    Save As
                  </button>
                </div>
              </div>
            )
          )
        )}
      </div>
      <ModalAlertTicker />

      <div
        ref={scrollBodyRef}
        className={cn(
          "flex-1 min-h-0 overflow-y-auto overflow-x-hidden no-scrollbar overscroll-contain",
          section === 'presets' ? "p-0 pb-2 sm:pb-3" : "px-2.5 pt-1.5 sm:px-4 sm:pt-2.5 pb-2 sm:pb-3"
        )}
        data-vaul-no-drag
      >
        <SmoothSwap contentKey={section} duration={0.18} yOffset={4}>
        {section === 'summary' && (
          <ActiveSummaryPanel
            cfg={cfg}
            identityLocked={identityLocked}
            setField={setField}
            renderField={renderField}
            errors={errors}
            riskAmount={riskAmount}
            activeVariants={activeVariants}
            isEdit={isEdit}
            editingVariantIdx={editingVariantIdx}
            SIGNALS={SIGNALS}
            TOOLTIPS={TOOLTIPS}
            getBaseSignalType={getBaseSignalType}
            getSignalParamsSchema={getSignalParamsSchema}
            onToggleEntrySignal={handleToggleEntrySignal}
            onRemoveEntryLayer={handleRemoveEntryLayer}
            onUpdateEntryLayer={handleUpdateEntryLayer}
            onToggleRequiredEntry={handleToggleRequiredEntry}
            onToggleExitSignal={handleToggleExitSignal}
            onRemoveExitLayer={handleRemoveLayer}
            onUpdateExitLayer={handleUpdateLayer}
            onToggleRequiredExit={handleToggleRequiredExit}
            onOpenFullSection={openFullSection}
            sectionOrder={sectionOrderMap.summary}
            onReorderSections={handleReorderTabSections}
            onResetSectionOrder={handleResetTabSections}
            ConfigFieldComponent={ConfigField}
            ToggleComponent={Toggle}
            onInputFocus={handleInputFocus}
          />
        )}


        {section === 'scan' && (
          <React.Suspense fallback={<ConfigTabFallback />}>
            <ScanTab
              activeVariants={activeVariants}
              identityLocked={identityLocked}
              baseConfig={baseConfig}
              baseConfigBackup={baseConfigBackup}
              cfg={cfg}
              expandedHelpMap={expandedHelpMap}
              getSectionErrorInfo={getSectionErrorInfo}
              handleInputFocus={handleInputFocus}
              openSectionId={openSectionId}
              orderSectionEntries={orderSectionEntries}
              renderField={renderField}
              setField={setField}
              setOpenSectionId={setOpenSectionId}
              toggleHelpKey={toggleHelpKey}
            />
          </React.Suspense>
        )}

        {section === 'strategy' && (
          <React.Suspense fallback={<ConfigTabFallback />}>
            <StrategyTab
              cfg={cfg}
              errors={errors}
              expandedHelpMap={expandedHelpMap}
              handleAddEntryLayer={handleAddEntryLayer}
              handleAddLayer={handleAddLayer}
              handleInputFocus={handleInputFocus}
              handleRemoveEntryLayer={handleRemoveEntryLayer}
              handleRemoveLayer={handleRemoveLayer}
              handleToggleEntrySignal={handleToggleEntrySignal}
              handleToggleExitSignal={handleToggleExitSignal}
              handleToggleRequiredEntry={handleToggleRequiredEntry}
              handleToggleRequiredExit={handleToggleRequiredExit}
              handleTrimExclusiveGroup={handleTrimExclusiveGroup}
              handleUpdateEntryLayer={handleUpdateEntryLayer}
              handleUpdateLayer={handleUpdateLayer}
              openSectionId={openSectionId}
              orderSectionEntries={orderSectionEntries}
              renderField={renderField}
              setField={setField}
              setOpenSectionId={setOpenSectionId}
              toggleHelpKey={toggleHelpKey}
            />
          </React.Suspense>
        )}

        {section === 'risk' && (
          <React.Suspense fallback={<ConfigTabFallback />}>
            <RiskTab
              addAlert={addAlert}
              cfg={cfg}
              expandedHelpMap={expandedHelpMap}
              getSectionErrorInfo={getSectionErrorInfo}
              handleSortMilestones={handleSortMilestones}
              hasUserLocalOverrideRef={hasUserLocalOverrideRef}
              lifetimeAnalytics={lifetimeAnalytics}
              openSectionId={openSectionId}
              orderSectionEntries={orderSectionEntries}
              renderField={renderField}
              riskAmount={riskAmount}
              sequence={sequence}
              setCfg={setCfg}
              setField={setField}
              setHasPendingSessionChanges={setHasPendingSessionChanges}
              setIsDirty={setIsDirty}
              setOpenSectionId={setOpenSectionId}
              suppressDraftSaveRef={suppressDraftSaveRef}
              toggleHelpKey={toggleHelpKey}
            />
          </React.Suspense>
        )}

        {section === 'env' && (
          <React.Suspense fallback={<ConfigTabFallback />}>
            <EnvTab
              cfg={cfg}
              expandedHelpMap={expandedHelpMap}
              getSectionErrorInfo={getSectionErrorInfo}
              handleModeSelect={handleModeSelect}
              isEdit={isEdit}
              modeWarning={modeWarning}
              onClose={onClose}
              openSectionId={openSectionId}
              orderSectionEntries={orderSectionEntries}
              renderField={renderField}
              selectedEngine={selectedEngine}
              setOpenSectionId={setOpenSectionId}
              toggleHelpKey={toggleHelpKey}
            />
          </React.Suspense>
        )}

        {section === 'smart' && (
          <React.Suspense fallback={<ConfigTabFallback />}>
            <SmartAutoDiscoveryPanel
              cfg={cfg}
              buildConfigToSave={buildConfigToSave}
              onLoadRecommendation={(recommendedConfig) => {
                if (identityLocked) {
                  addAlert({ level: 'warn', title: 'Strategy Locked', message: 'Save the recommendation as a preset and add it as a variant instead.' });
                  return;
                }
                hasUserLocalOverrideRef.current = true;
                suppressDraftSaveRef.current = false;
                const flattened = flattenConfig(recommendedConfig);
                setCfg(flattened);
                setIsDirty(true);
                setHasPendingSessionChanges(true);
                validate(flattened);
                if (!isEdit) persistDraft(flattened, loadedPresetName);
                addAlert({
                  level: 'success',
                  title: 'Recommendation Applied',
                  message: `Applied smart strategy "${recommendedConfig.strategy_label || 'Recommended'}" settings to active draft.`,
                });
              }}
              savePreset={savePreset}
              onOpenSaveAsNew={handleOpenSaveAsNew}
            />
          </React.Suspense>
        )}

        {section === 'backtest' && (
          <React.Suspense fallback={<ConfigTabFallback />}>
            <BacktestWorkbenchPanel
              cfg={cfg}
              setField={setField}
              buildConfigToSave={buildConfigToSave}
              onSave={onSave}
              onOpenSaveAsNew={handleOpenSaveAsNew}
            />
          </React.Suspense>
        )}

        </SmoothSwap>

        {section === 'presets' && (
          <React.Suspense fallback={<ConfigTabFallback />}>
            <PresetsTab
              activeBasePresetName={activeBasePresetName}
              activeGroupExpanded={activeGroupExpanded}
              addedGroupExpanded={addedGroupExpanded}
              activeVariants={activeVariants}
              addAlert={addAlert}
              allVisibleSelected={allVisibleSelected}
              baseConfigBackup={baseConfigBackup}
              canonicalModalConfig={canonicalModalConfig}
              cfg={cfg}
              clearAllVariants={clearAllVariants}
              duplicatePreset={duplicatePreset}
              editingVariantIdx={editingVariantIdx}
              filteredPresets={filteredPresets}
              handleCopyActiveToClipboard={handleCopyActiveToClipboard}
              handleCopyActiveToMode={handleCopyActiveToMode}
              handleCopyPresetItem={handleCopyPresetItem}
              handleCopyPresetToMode={handleCopyPresetToMode}
              handleCopySelectedPresets={handleCopySelectedPresets}
              handleCopySelectedPresetsToMode={handleCopySelectedPresetsToMode}
              handleDeleteSelectedPresets={handleDeleteSelectedPresets}
              handleExportPresetItem={handleExportPresetItem}
              handleExportSelectedPresets={handleExportSelectedPresets}
              handleExportSessionBundle={handleExportSessionBundle}
              handleExportToFile={handleExportToFile}
              handleFileImport={handleFileImport}
              handleOpenSaveAsNew={handleOpenSaveAsNew}
              handlePasteActiveFromClipboard={handlePasteActiveFromClipboard}
              handlePromotePastWeekFromModal={handlePromotePastWeekFromModal}
              handleRollbackTimelineFromModal={handleRollbackTimelineFromModal}
              handleSectionChange={handleSectionChange}
              handleSelectAllPresets={handleSelectAllPresets}
              handleTogglePresetFilters={handleTogglePresetFilters}
              isCopyingToMode={isCopyingToMode}
              isDirty={isDirty}
              lastEditedLabel={lastEditedLabel}
              lastEditedLocation={lastEditedLocation}
              libraryExpanded={libraryExpanded}
              loadPreset={loadPreset}
              loadedPresetName={loadedPresetName}
              navigateToLastEdited={navigateToLastEdited}
              openPatchOverlay={openPatchOverlay}
              openPresetCompare={openPresetCompare}
              openSectionId={openSectionId}
              presetBacktestFilter={presetBacktestFilter}
              presetFiltersExpanded={presetFiltersExpanded}
              presetPartition={presetPartition}
              presetScopeFilter={presetScopeFilter}
              presetSearch={presetSearch}
              presetSearchInputRef={presetSearchInputRef}
              presetSearchOpen={presetSearchOpen}
              presetSideFilter={presetSideFilter}
              presetSortBy={presetSortBy}
              presetTabFilter={presetTabFilter}
              presetTimeframeFilter={presetTimeframeFilter}
              presetUsageFilter={presetUsageFilter}
              presets={presets}
              presetsLoading={presetsLoading}
              presetsLoadError={presetsLoadError}
              onRetryPresets={fetchPresets}
              promoteVariantToBaseByIndex={promoteVariantToBaseByIndex}
              promotingStrategyLabel={promotingStrategyLabel}
              promotionEvents={promotionEvents}
              promotionEventsLoading={promotionEventsLoading}
              promotionPanelMode={promotionPanelMode}
              recentExpanded={recentExpanded}
              recordRecentlyUsed={recordRecentlyUsed}
              resetPresetSecondaryFilters={resetPresetSecondaryFilters}
              runtimeStatusByName={runtimeStatusByName}
              runtimeSummary={presetRuntimeSummary}
              viewMode={viewMode}
              savePreset={savePreset}
              searchGroupOverrides={searchGroupOverrides}
              selectedDeletionStats={selectedDeletionStats}
              selectedEngine={selectedEngine}
              selectedPresetNames={selectedPresetNames}
              sessionActive={sessionActive}
              sessionList={sessionList}
              setActiveGroupExpanded={setActiveGroupExpanded}
              setAddedGroupExpanded={setAddedGroupExpanded}
              setLibraryExpanded={setLibraryExpanded}
              setOpenSectionId={setOpenSectionId}
              setPresetBacktestFilter={setPresetBacktestFilter}
              setPresetScopeFilter={setPresetScopeFilter}
              setPresetSearch={setPresetSearch}
              setPresetSearchOpen={setPresetSearchOpen}
              setPresetSideFilter={setPresetSideFilter}
              setPresetSortBy={setPresetSortBy}
              setPresetTabFilter={setPresetTabFilter}
              setPresetTimeframeFilter={setPresetTimeframeFilter}
              setPresetUsageFilter={setPresetUsageFilter}
              setPresetToDelete={setPresetToDelete}
              setRecentExpanded={setRecentExpanded}
              setSearchGroupOverrides={setSearchGroupOverrides}
              setSelectedPresetNames={setSelectedPresetNames}
              startEditingVariant={startEditingVariant}
              toggleSelectPreset={toggleSelectPreset}
              toggleVariant={toggleVariant}
              tradeHistory={tradeHistory}
              updateVariantsList={updateVariantsList}
            />
          </React.Suspense>
        )}
      </div>

      <div className="p-2 sm:p-2.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] border-t border-border bg-surface flex flex-col gap-2 sticky bottom-0 shrink-0 z-30">
        {/* Mobile Keyboard Accessory Bar: Prev / Next field stepper + Done dismissal while typing */}
        {isInputFocused && (
          <div className="flex sm:hidden items-center justify-between gap-2 pb-1 border-b border-border/40">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onMouseDown={(e) => { e.preventDefault(); }}
                onPointerDown={() => {
                  if (blurCheckTimerRef.current) clearTimeout(blurCheckTimerRef.current);
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  stepFocusedField(-1);
                }}
                className="h-7 px-2.5 rounded-lg bg-background border border-border text-xs font-semibold text-text/90 active:scale-95 transition-transform cursor-pointer"
              >
                ↑ Prev
              </button>
              <button
                type="button"
                onMouseDown={(e) => { e.preventDefault(); }}
                onPointerDown={() => {
                  if (blurCheckTimerRef.current) clearTimeout(blurCheckTimerRef.current);
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  stepFocusedField(1);
                }}
                className="h-7 px-2.5 rounded-lg bg-background border border-border text-xs font-semibold text-text/90 active:scale-95 transition-transform cursor-pointer"
              >
                ↓ Next
              </button>
            </div>
            <button
              type="button"
              onMouseDown={(e) => { e.preventDefault(); }}
              onPointerDown={() => {
                if (blurCheckTimerRef.current) clearTimeout(blurCheckTimerRef.current);
              }}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                dismissMobileKeyboard();
              }}
              className="h-7 px-3 rounded-lg bg-accent/15 border border-accent/35 text-xs font-bold text-accent active:scale-95 transition-transform cursor-pointer"
            >
              Done
            </button>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
          <div
            className={cn(
              "items-center justify-between sm:justify-start gap-1.5 w-full sm:w-auto sm:shrink-0 min-w-0",
              isInputFocused ? "hidden sm:flex" : "flex",
              footerUtilityShielded && "pointer-events-none"
            )}
          >
             <div className="flex items-center gap-1.5 min-w-0">
               <Btn
                 variant="ghost"
                 onClick={(e) => {
                   if (isFooterActionShielded()) {
                     e.preventDefault();
                     e.stopPropagation();
                     return;
                   }
                   onClose();
                 }}
                 className="h-9 px-2.5 sm:px-3 text-xs shrink-0"
               >
                 Cancel
               </Btn>
               {(isDirty || hasPendingSessionChanges) && (
                 <Btn
                   variant="ghost"
                   onClick={(e) => {
                     if (isFooterActionShielded()) {
                       e.preventDefault();
                       e.stopPropagation();
                       return;
                     }
                     resetToLastSaved();
                   }}
                   className="text-red hover:bg-red/5 h-9 px-2.5 sm:px-3 text-xs shrink-0"
                 >
                   Reset
                 </Btn>
               )}
             </div>
             <div className="flex items-center gap-1.5 shrink-0">
               <Tooltip content={editingVariantIdx !== null ? `Copy ONLY Variant "${cfg.strategy_label || 'Variant'}" JSON` : 'Copy Isolated Base Strategy JSON (No Variants Bundled)'}>
                 <CopyButton
                    getValue={() => JSON.stringify(getIsolatedActiveExport(), null, 2)}
                    className="w-9 h-9 flex items-center justify-center border border-border rounded-lg hover:bg-white/5 transition-all shrink-0"
                 />
               </Tooltip>
               <Tooltip content="Paste or Patch Configuration from Clipboard">
                  <Btn
                    variant="ghost"
                    onClick={(e) => {
                      if (isFooterActionShielded()) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      handlePasteConfig();
                    }}
                    aria-label="Paste Configuration from Clipboard"
                    className="w-9 h-9 p-0 flex items-center justify-center border border-border rounded-lg hover:bg-accent/5 hover:border-accent/40 transition-all shrink-0"
                  >
                    <ClipboardPaste size={14} className="text-dim group-hover:text-accent" />
                  </Btn>
               </Tooltip>
               <Tooltip content="Patch Configuration with Partial JSON">
                  <Btn
                    variant="ghost"
                    onClick={(e) => {
                      if (isFooterActionShielded()) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      openPatchOverlay();
                    }}
                    aria-label="Patch Configuration with Partial JSON"
                    className="w-9 h-9 p-0 flex items-center justify-center border border-border rounded-lg hover:bg-accent/5 hover:border-accent/40 transition-all shrink-0"
                  >
                    <GitMerge size={14} className="text-dim group-hover:text-accent" />
                  </Btn>
               </Tooltip>
             </div>
          </div>
          <Btn
            variant="primary"
            loading={loading}
            disabled={loading || (!isEdit && apiStatus?.isBanned)}
            onPointerDown={() => {
              primaryActionPointerDownRef.current = true;
              if (typeof window !== 'undefined') {
                const releasePrimaryPress = () => {
                  primaryActionPointerDownRef.current = false;
                };
                window.addEventListener('pointerup', releasePrimaryPress, { once: true });
                window.addEventListener('pointercancel', releasePrimaryPress, { once: true });
              }
              if (blurCheckTimerRef.current) {
                clearTimeout(blurCheckTimerRef.current);
                blurCheckTimerRef.current = null;
              }
              if (document.activeElement instanceof HTMLElement && modalRef.current?.contains(document.activeElement)) {
                document.activeElement.blur();
              }
            }}
            onClick={async () => {
              primaryActionPointerDownRef.current = false;
              setIsInputFocused(false);
              if (!isEdit && apiStatus?.isBanned) {
                addAlert?.({ level: 'error', title: 'Action Blocked', message: 'Cannot start session while API ban / geo-restriction is active.' });
                return;
              }
              const launchConfig = selectedEngine && !isEdit
                ? { ...cfg, trading_mode: selectedEngine, paper_mode: selectedEngine === 'paper' }
                : cfg;
              const errs = getValidationErrors(launchConfig);
              const blockingKeys = Object.keys(errs).filter(k => !k.endsWith('_warn'));
              if (blockingKeys.length === 0) {
                 if (editingVariantIdx !== null && !baseConfigBackup) {
                   addAlert({ level: 'error', title: 'Base Configuration Unavailable', message: 'Close and reopen the editor before applying variant changes.' });
                   return;
                 }
                 const payload = { ...buildConfigToSave(), _presetLoaded: presetLoaded, _isMergedRootConfig: true };
                 const baseLabel = String(payload.strategy_label || '').trim();
                 const labels = [baseLabel, ...(payload.strategy_variants || []).map(v => String(v?.strategy_label || '').trim())];
                 if (new Set(labels.map(label => label.toLowerCase())).size !== labels.length) {
                   addAlert({ level: 'error', title: 'Duplicate Strategy Label', message: 'Base and variant labels must be unique. Rename the conflicting strategy before applying changes.' });
                   return;
                 }
                 const runningBase = presetRuntimeContext.liveBaseLabel;
                 if (sessionActive && (!runningBase || baseLabel !== runningBase)) {
                   addAlert({ level: 'warn', title: 'Base Strategy Locked', message: 'The base is locked while the session is active. Keep the current base or reopen the editor to restore it.'  });
                   return;
                 }
                 const saved = await onSave(payload);
                 if (saved === false) return;
                 if (payload.strategy_label) recordRecentlyUsed(payload.strategy_label);
                 if (Array.isArray(payload.strategy_variants)) {
                   payload.strategy_variants.forEach(v => {
                     if (v?.strategy_label) recordRecentlyUsed(v.strategy_label);
                   });
                 }
                 suppressDraftSaveRef.current = true;
                 if (typeof sessionStorage !== 'undefined') {
                   sessionStorage.removeItem(engineStorageKey('config_draft'));
                 }
                 hasUserLocalOverrideRef.current = false;
                 setHasPendingSessionChanges(false);
                 setIsDirty(false);
              } else {
                 const firstKey = blockingKeys[0];
                 const targetTab = TAB_ERROR_MAP[firstKey];
                 const targetSection = SECTION_ERROR_MAP[firstKey];
                 const failingSections = Array.from(new Set(blockingKeys.map(k => SECTION_LABELS[SECTION_ERROR_MAP[k]]).filter(Boolean)));
                 if (targetTab && section !== 'summary') {
                   handleSectionChange(targetTab, targetSection || null);
                 } else if (targetSection && section === targetTab) {
                   handleSectionInteract(targetSection);
                   setOpenSectionId(targetSection);
                   if (typeof document !== 'undefined' && typeof requestAnimationFrame !== 'undefined') {
                     requestAnimationFrame(() => {
                       document.getElementById(targetSection)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                     });
                   }
                 } else if (section === 'summary') {
                   const el = document.getElementById(targetTab === 'env' ? 'summary_env' : targetTab === 'scan' ? 'summary_scan' : 'summary_risk');
                   el?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                 }
                 addAlert?.({
                   level: 'error',
                   title: 'Configuration Validation Failed',
                   message: failingSections.length > 0
                     ? `Fix errors in: ${failingSections.join(', ')}`
                     : `Please resolve ${blockingKeys.length} validation error(s) before saving.`
                 });
              }
            }}
            className={cn(
              "w-full sm:w-auto sm:flex-1 min-w-0 min-h-[40px] sm:h-9 py-2 sm:py-1.5 px-3 sm:px-4 flex items-center justify-center gap-1.5 text-xs font-bold whitespace-nowrap",
              !isEdit && apiStatus?.isBanned && "opacity-50 cursor-not-allowed"
            )}
          >
            {!isEdit && apiStatus?.isBanned ? 'Disabled (API Ban)' : (isEdit ? 'Apply Changes' : selectedEngine === 'live' ? 'Start Live' : selectedEngine === 'paper' ? 'Start Paper' : 'Start Session')}
            {(isDirty || hasPendingSessionChanges) && <span className="w-1.5 h-1.5 rounded-full bg-white/80 animate-pulse" />}
          </Btn>
        </div>
      </div>

      <ConfirmationModal
        isOpen={!!presetToDelete}
        onClose={() => setPresetToDelete(null)}
        onConfirm={() => deletePreset(presetToDelete)}
        title="Delete Strategy Preset?"
        message={`Are you sure you want to permanently remove "${presetToDelete}"? This will delete the configuration from the database and cannot be undone.`}
        confirmText="Delete Preset"
        variant="danger"
        loading={isDeleting}
      />

      <ConfirmationModal
        isOpen={!!bulkDeleteConfirmState}
        onClose={() => setBulkDeleteConfirmState(null)}
        onConfirm={confirmDeleteSelectedPresets}
        title={`Delete ${bulkDeleteConfirmState?.names?.length || 0} Strategy Preset${(bulkDeleteConfirmState?.names?.length || 0) === 1 ? '' : 's'}?`}
        message={
          bulkDeleteConfirmState
            ? `Permanently delete ${bulkDeleteConfirmState.names.length} preset${bulkDeleteConfirmState.names.length === 1 ? '' : 's'} from the database?${
                bulkDeleteConfirmState.skipped?.length > 0
                  ? ` ${bulkDeleteConfirmState.skipped.length} running or protected preset${bulkDeleteConfirmState.skipped.length === 1 ? '' : 's'} (${bulkDeleteConfirmState.skipped.map(s => s.name).slice(0, 3).join(', ')}${bulkDeleteConfirmState.skipped.length > 3 ? '…' : ''}) will be kept safe.`
                  : ' This cannot be undone.'
              }`
            : ''
        }
        confirmText={`Delete ${bulkDeleteConfirmState?.names?.length || 0}`}
        variant="danger"
        loading={isDeleting}
      />

      {saveModalState.isOpen && (
        <React.Suspense fallback={null}>
          <SavePresetModal
        isOpen={saveModalState.isOpen}
        onClose={() => setSaveModalState(prev => ({ ...prev, isOpen: false }))}
        onSave={handleConfirmSaveAsNew}
        defaultName={saveModalState.defaultName}
        configSummary={saveModalState.configSummary}
        targetConfig={saveModalState.targetConfig || cfg}
        existingPresets={presets}
      />
        </React.Suspense>
      )}

      {compareModalState.open && (
        <PresetDiffCompareModal
          open={compareModalState.open}
          onOpenChange={handleCompareOpenChange}
          presets={presets}
          activeConfig={compareModalState.activeSnapshot || canonicalModalConfig}
          activeName={loadedPresetName || cfg.strategy_label || 'Current Draft'}
          initialLeftId={compareModalState.leftId}
          initialRightId={compareModalState.rightId}
          onLoadPreset={loadPreset}
          onApplySelectedFields={handleApplySelectedPresetFields}
        />
      )}

      <AnimatePresence>
        {showPasteOverlay && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-[120] flex items-center justify-center p-4 bg-background/80 backdrop-blur-md"
          >
            <motion.div
              data-testid="safe-import-paste-studio"
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              className="w-full max-w-2xl bg-surface border border-border rounded-2xl shadow-2xl overflow-hidden p-5 flex flex-col gap-3.5 max-h-[92vh] overflow-y-auto"
            >
              <div className="flex flex-col gap-2">
                <div className="flex justify-between items-center">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-accent/10 flex items-center justify-center text-accent shrink-0">
                      {pasteMode === 'patch' ? <GitMerge size={16} /> : pasteMode === 'add_variant' ? <Layers size={16} /> : pasteMode === 'save_preset' || pasteMode === 'import_library' ? <Save size={16} /> : <ClipboardPaste size={16} />}
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm font-black uppercase tracking-tight truncate">
                        {pasteMode === 'import_library'
                          ? 'Import Presets to Library'
                          : pasteMode === 'save_preset'
                            ? 'Save Imported Strategy as Preset'
                            : pasteMode === 'add_variant'
                              ? 'Add Imported Strategy as Variant'
                              : pasteMode === 'patch'
                                ? 'Patch Configuration'
                                : editingVariantIdx !== null
                                  ? `Replace Variant "${cfg.strategy_label || 'Variant'}"`
                                  : 'Replace Base Configuration'}
                      </h3>
                      <p className="text-[10px] text-dim truncate">
                        Source: {pasteSourceLabel} · Active strategy stays untouched unless you pick Patch or Replace All
                      </p>
                    </div>
                    <InfoHelpButton
                      open={!!expandedHelpMap.paste_overlay_help}
                      onToggle={() => toggleHelpKey('paste_overlay_help')}
                      label="Paste Configuration"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => { setShowPasteOverlay(false); setPasteValue(''); setPasteError(null); }}
                    className="p-1 hover:bg-white/5 rounded-full transition-colors shrink-0 cursor-pointer"
                  >
                    <X size={16} className="text-dim" />
                  </button>
                </div>
                {expandedHelpMap.paste_overlay_help && (
                  <InfoDropdownBox>
                    Choose a safe destination: Save as Preset adds to your library without touching your active Base/Variants; Add as Variant stages alongside Base; Patch (Merge) merges only specified keys; Replace All explicitly replaces the current target while preserving sibling variants.
                  </InfoDropdownBox>
                )}
              </div>

              {/* Destination Mode Selector (hidden only for multi-preset arrays which always import safely to library) */}
              {pastePreview?.classified?.kind !== 'preset_array' && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="grid grid-cols-2 sm:inline-flex rounded-lg border border-border bg-background/70 p-0.5 gap-0.5 w-full sm:w-auto" role="group" aria-label="Import destination">
                    <button
                      type="button"
                      data-testid="paste-mode-save-preset"
                      onClick={() => { setPasteMode('save_preset'); setPasteModeManual(true); }}
                      className={cn(
                        "px-2.5 py-1.5 sm:py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap",
                        pasteMode === 'save_preset'
                          ? "bg-green text-black"
                          : "text-dim hover:text-text"
                      )}
                    >
                      Save as Preset
                    </button>
                    <button
                      type="button"
                      data-testid="paste-mode-add-variant"
                      onClick={() => { setPasteMode('add_variant'); setPasteModeManual(true); }}
                      className={cn(
                        "px-2.5 py-1.5 sm:py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap",
                        pasteMode === 'add_variant'
                          ? "bg-accent text-white"
                          : "text-dim hover:text-text"
                      )}
                    >
                      Add as Variant
                    </button>
                    <button
                      type="button"
                      data-testid="paste-mode-patch"
                      onClick={() => { setPasteMode('patch'); setPasteModeManual(true); }}
                      className={cn(
                        "px-2.5 py-1.5 sm:py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap",
                        pasteMode === 'patch'
                          ? "bg-accent text-white"
                          : "text-dim hover:text-text"
                      )}
                    >
                      Patch (Merge)
                    </button>
                    <button
                      type="button"
                      data-testid="paste-mode-replace"
                      onClick={() => { setPasteMode('replace'); setPasteModeManual(true); }}
                      className={cn(
                        "px-2.5 py-1.5 sm:py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap",
                        pasteMode === 'replace'
                          ? "bg-amber text-black"
                          : "text-dim hover:text-text"
                      )}
                    >
                      Replace All
                    </button>
                  </div>

                  {pasteMode === 'patch' && editingVariantIdx === null && activeVariants.length > 0 && (
                    <div className="flex items-center gap-1.5 text-[11px] text-dim">
                      <span className="font-semibold shrink-0">Target:</span>
                      <BrandedSelect
                        value={pasteTargetLabel}
                        onChange={(e) => setPasteTargetLabel(e.target.value)}
                        aria-label="Target Strategy for Patch"
                        size="xs"
                        className="h-7 min-h-[28px] w-auto max-w-[200px] bg-background text-[11px]"
                      >
                        <option value="__base__">Base: {cfg.strategy_label || 'Momentum Strategy'}</option>
                        {activeVariants.map((v, idx) => {
                          const label = v?.strategy_label || `Variant ${idx + 1}`;
                          return (
                            <option key={`${label}-${idx}`} value={label}>
                              Variant: {label}
                            </option>
                          );
                        })}
                      </BrandedSelect>
                    </div>
                  )}
                </div>
              )}

              {/* Editable Preset / Variant Name when saving non-destructively */}
              {(pasteMode === 'save_preset' || pasteMode === 'add_variant') && pastePreview?.classified?.kind !== 'preset_array' && (
                <label className="flex flex-col gap-1 text-left">
                  <span className="text-[10.5px] font-semibold text-dim">
                    {pasteMode === 'save_preset' ? 'New Preset Name (auto-deduplicated so existing presets are never overwritten)' : 'New Variant Label'}
                  </span>
                  <input
                    type="text"
                    data-testid="paste-safe-name-input"
                    value={pastePresetName}
                    onChange={(e) => setPastePresetName(e.target.value)}
                    placeholder={pastePreview?.classified?.suggestedName || 'Imported Strategy'}
                    className="h-9 px-3 rounded-xl bg-background border border-border text-xs font-semibold text-text focus:outline-none focus:border-accent"
                  />
                </label>
              )}

              <div className="flex flex-col gap-2 text-left">
                <SearchableJsonEditor
                  ref={pasteEditorRef}
                  value={pasteValue}
                  onChange={handlePasteAreaChange}
                  onFormat={(formatted) => setPasteValue(formatted)}
                  placeholder={
                    pasteMode === 'patch'
                      ? '{ "sl_distance_pct": 2.7, "signal_params": { "ema_fast_period": 9 } }'
                      : '{ "strategy_label": "Scalp Momentum", ... } or [{ "name": "...", "config": { ... } }]'
                  }
                  errorMessage={pasteError || (pasteMode === 'patch' ? pastePreview?.analysis?.error : null)}
                  isValid={Boolean(
                    pasteValue.trim() &&
                    pastePreview &&
                    !pasteError &&
                    !(pasteMode === 'patch' && pastePreview?.analysis?.error)
                  )}
                  autoFocus
                  statusContent={
                    pasteValue.trim() && pastePreview ? (
                      <span className="text-[10px] text-green font-bold flex items-center gap-1 uppercase">
                        <CheckCircle2 size={12} />
                        {pastePreview.classified.kind === 'preset_array'
                          ? `Valid Preset Array (${pastePreview.classified.items.length} presets)`
                          : pastePreview.classified.kind === 'partial_patch'
                            ? 'Valid Partial JSON Patch'
                            : pastePreview.classified.kind === 'session_bundle'
                              ? `Valid Strategy Bundle (+${pastePreview.classified.variantCount} variants)`
                              : 'Valid Single Strategy JSON'}
                      </span>
                    ) : (
                      <span className="text-[9px] text-dim font-bold uppercase tracking-wider">
                        Awaiting JSON input
                      </span>
                    )
                  }
                />

                {/* Live Destination Safety & Diff Summary */}
                {pastePreview && (
                  <div className="rounded-xl border border-border/80 bg-background/60 px-3 py-2.5 text-[11px] flex flex-col gap-1.5">
                    {pastePreview.classified.kind === 'preset_array' ? (
                      <div className="text-green font-semibold">
                        Will safely save {pastePreview.classified.items.length} preset(s) into your Preset Library with unique names. Your active Base &amp; Variants will NOT be changed.
                      </div>
                    ) : pasteMode === 'save_preset' ? (
                      <div className="text-green font-semibold">
                        Safe mode: saves &ldquo;{pastePresetName || pastePreview.classified.suggestedName}&rdquo; as a standalone preset in your library. Your current active Base &amp; Variants remain 100% untouched.
                      </div>
                    ) : pasteMode === 'add_variant' ? (
                      <div className="text-accent font-semibold">
                        Safe mode: stages &ldquo;{pastePresetName || pastePreview.classified.suggestedName}&rdquo; as a new variant ({activeVariants.length}/{CONFIG_LIMITS.MAX_VARIANTS} used). Your Base strategy and sibling variants remain untouched.
                      </div>
                    ) : pasteMode === 'patch' && pastePreview.analysis && !pastePreview.analysis.error ? (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-text">
                            {pastePreview.analysis.patchedKeyCount > 0
                              ? `Merging ${pastePreview.analysis.patchedKeyCount} field(s) into "${pastePreview.analysis.targetLabel}"`
                              : 'No recognized configuration keys in patch'}
                          </span>
                          {pastePreview.analysis.resolvedTarget !== 'variant' && pastePreview.analysis.preservedVariantsCount > 0 && (
                            <span className="text-[10px] text-dim font-mono">
                              {pastePreview.analysis.preservedVariantsCount} variant(s) preserved
                            </span>
                          )}
                        </div>
                        {pastePreview.analysis.detailedChanges.length > 0 && (
                          <div className="text-[10px] font-mono text-dim truncate">
                            {pastePreview.analysis.detailedChanges.slice(0, 6).map((c) => `${c.path}${c.action === 'removed' ? ' (remove)' : ''}`).join(', ')}
                            {pastePreview.analysis.detailedChanges.length > 6
                              ? ` +${pastePreview.analysis.detailedChanges.length - 6} more`
                              : ''}
                          </div>
                        )}
                        {pastePreview.analysis.unknownKeys.length > 0 && (
                          <div className="text-[10px] text-amber font-semibold flex flex-wrap items-center gap-1">
                            <AlertTriangle size={11} className="shrink-0" />
                            <span>
                              Ignoring {pastePreview.analysis.unknownKeys.length} unknown key(s):
                            </span>
                            {pastePreview.analysis.unknownKeys.slice(0, 4).map((uk) => (
                              <button
                                key={uk}
                                type="button"
                                onClick={() => pasteEditorRef.current?.jumpToKey(uk)}
                                className="px-1.5 py-0.5 rounded bg-amber/15 border border-amber/35 font-mono text-[9.5px] text-amber hover:bg-amber/25 cursor-pointer transition-colors"
                              >
                                {uk}
                              </button>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-amber font-semibold">
                            {editingVariantIdx !== null
                              ? `Replaces ONLY variant "${cfg.strategy_label || 'Variant'}" (Base & sibling variants stay safe).`
                              : `Replaces active Base "${cfg.strategy_label || 'Base'}". Omitted fields reset to defaults.`}
                          </span>
                          {pastePreview.analysis?.isPartial && (
                            <button
                              type="button"
                              onClick={() => { setPasteMode('patch'); setPasteModeManual(true); }}
                              className="text-[10px] font-bold text-accent hover:underline shrink-0 cursor-pointer"
                            >
                              Switch to Patch
                            </button>
                          )}
                        </div>
                        {editingVariantIdx === null && activeVariants.length > 0 && (
                          <label className="inline-flex items-center gap-2 text-[10.5px] text-text/90 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={pastePreserveVariants}
                              onChange={(e) => setPastePreserveVariants(e.target.checked)}
                              className="w-3.5 h-3.5 rounded accent-accent cursor-pointer"
                            />
                            <span>Preserve my {activeVariants.length} staged variant(s)</span>
                          </label>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-2 justify-end">
                <Btn
                  variant="ghost"
                  disabled={isPatchingLive || isImportingSafeAction}
                  onClick={() => { setShowPasteOverlay(false); setPasteValue(''); setPasteError(null); }}
                  className="px-3.5 py-2 text-xs"
                >
                  Cancel
                </Btn>
                {isEdit && strategyId && pasteMode === 'patch' && pastePreview?.classified?.kind !== 'preset_array' && (
                  <Btn
                    variant="ghost"
                    loading={isPatchingLive}
                    disabled={
                      isPatchingLive ||
                      isImportingSafeAction ||
                      !!pasteError ||
                      !pasteValue.trim() ||
                      !pastePreview?.analysis ||
                      !!pastePreview.analysis.error ||
                      pastePreview.analysis.patchedKeyCount === 0
                    }
                    onClick={handlePatchAndSaveLive}
                    className="px-3.5 py-2 text-xs border border-accent/50 text-accent hover:bg-accent/10"
                  >
                    Patch & Save Live
                  </Btn>
                )}
                <Btn
                  variant="primary"
                  loading={isImportingSafeAction}
                  disabled={
                    isPatchingLive ||
                    isImportingSafeAction ||
                    !!pasteError ||
                    !pasteValue.trim() ||
                    !pastePreview ||
                    (pasteMode === 'patch' && pastePreview.classified.kind !== 'preset_array' && (
                      !pastePreview.analysis ||
                      !!pastePreview.analysis.error ||
                      pastePreview.analysis.patchedKeyCount === 0
                    ))
                  }
                  onClick={handleExecuteSafePasteAction}
                  className={cn(
                    "px-4 py-2 text-xs font-semibold",
                    pasteMode === 'save_preset' || pasteMode === 'import_library'
                      ? "bg-green text-black hover:bg-green/90"
                      : pasteMode === 'add_variant'
                        ? "bg-accent text-white hover:bg-accent/90"
                        : pasteMode === 'replace'
                          ? "bg-amber text-black hover:bg-amber/90"
                          : "bg-accent text-white"
                  )}
                >
                  {pastePreview?.classified?.kind === 'preset_array'
                    ? `Import ${pastePreview.classified.items.length} Preset(s) to Library`
                    : pasteMode === 'save_preset'
                      ? 'Save as New Preset'
                      : pasteMode === 'add_variant'
                        ? 'Add as Variant'
                        : pasteMode === 'patch'
                          ? 'Apply Patch'
                          : editingVariantIdx !== null
                            ? 'Replace Variant'
                            : 'Replace Base'}
                </Btn>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

