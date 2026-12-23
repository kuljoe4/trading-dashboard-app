import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Search, X, ChevronUp, ChevronDown, AlertTriangle, Code2, Crosshair } from 'lucide-react';
import { cn } from './ui/primitives';
import {
  findTextMatches,
  extractErrorLocations,
  findJsonKeyValueRange,
  formatJsonText,
  buildHighlightSegments,
} from '../utils/jsonEditorSearch';

const SEGMENT_CLASS_BY_KIND = {
  'active-search': 'bg-amber-400/55 ring-1 ring-amber-300/90 text-transparent rounded-[2px]',
  search: 'bg-amber-400/22 text-transparent rounded-[2px]',
  'active-error-token': 'bg-red/45 ring-1 ring-red/90 text-transparent rounded-[2px]',
  'error-token': 'bg-red/30 text-transparent rounded-[2px]',
  'active-error-line': 'bg-red/20 text-transparent rounded-[2px]',
  'error-line': 'bg-red/12 text-transparent rounded-[2px]',
};

/**
 * JSON editor with live case-insensitive search, dual search + error line
 * highlighting, smooth scroll-to-match / scroll-to-error-line, 1-click value
 * selection for quick edits, and 1-click JSON formatting.
 */
export const SearchableJsonEditor = forwardRef(function SearchableJsonEditor(
  {
    value = '',
    onChange,
    onFormat = null,
    placeholder = '',
    errorMessage = null,
    isValid = false,
    autoFocus = false,
    statusContent = null,
    testId = 'searchable-json-editor',
  },
  ref
) {
  const textareaRef = useRef(null);
  const backdropRef = useRef(null);
  const searchInputRef = useRef(null);
  const lastAutoScrolledErrorRef = useRef(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const [activeErrorIndex, setActiveErrorIndex] = useState(0);

  const searchMatches = useMemo(() => findTextMatches(value, searchQuery), [value, searchQuery]);
  const errorLocations = useMemo(() => extractErrorLocations(value, errorMessage), [value, errorMessage]);

  const safeSearchIndex = searchMatches.length > 0
    ? ((activeSearchIndex % searchMatches.length) + searchMatches.length) % searchMatches.length
    : -1;

  const safeErrorIndex = errorLocations.length > 0
    ? ((activeErrorIndex % errorLocations.length) + errorLocations.length) % errorLocations.length
    : -1;

  const highlightSegments = useMemo(
    () =>
      buildHighlightSegments(value, {
        searchMatches,
        activeSearchIndex: safeSearchIndex,
        errorLocations,
        activeErrorIndex: safeErrorIndex,
      }),
    [value, searchMatches, safeSearchIndex, errorLocations, safeErrorIndex]
  );

  const canFormat = useMemo(() => {
    if (!value || !value.trim()) return false;
    try {
      JSON.parse(value);
      return true;
    } catch {
      return false;
    }
  }, [value]);

  const syncScroll = useCallback(() => {
    const ta = textareaRef.current;
    const bd = backdropRef.current;
    if (!ta || !bd) return;
    bd.scrollTop = ta.scrollTop;
    bd.scrollLeft = ta.scrollLeft;
  }, []);

  const scrollToMarkedTarget = useCallback((selector) => {
    const run = () => {
      const ta = textareaRef.current;
      const bd = backdropRef.current;
      if (!ta || !bd) return;
      const mark = bd.querySelector(selector);
      if (!mark) return;
      const desiredTop = Math.max(0, mark.offsetTop - Math.floor(ta.clientHeight * 0.35));
      ta.scrollTop = desiredTop;
      bd.scrollTop = desiredTop;
      bd.scrollLeft = ta.scrollLeft;
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(run);
    } else {
      run();
    }
  }, []);

  const focusAndSelectRange = useCallback((start, end, selectorToCenter = null) => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.focus({ preventScroll: true });
    try {
      ta.setSelectionRange(start, end);
    } catch {
      // Ignore selection errors in non-DOM test environments
    }
    if (selectorToCenter) {
      scrollToMarkedTarget(selectorToCenter);
    } else {
      syncScroll();
    }
  }, [scrollToMarkedTarget, syncScroll]);

  // Keep activeSearchIndex bounded when query changes
  useEffect(() => {
    setActiveSearchIndex(0);
  }, [searchQuery]);

  // Scroll to active search match whenever query or index changes
  useEffect(() => {
    if (!searchQuery || safeSearchIndex < 0) return;
    scrollToMarkedTarget('[data-active-search="true"]');
  }, [searchQuery, safeSearchIndex, scrollToMarkedTarget]);

  // Auto-scroll straight to offending line when a new backend validation error arrives
  useEffect(() => {
    if (!errorMessage) {
      lastAutoScrolledErrorRef.current = null;
      setActiveErrorIndex(0);
      return;
    }
    if (errorLocations.length === 0) return;
    if (lastAutoScrolledErrorRef.current === errorMessage) return;

    lastAutoScrolledErrorRef.current = errorMessage;
    setActiveErrorIndex(0);

    const primary = errorLocations[0];
    // For validation errors (triggered on Save/Patch click), auto-scroll immediately.
    // For syntax errors while the user is actively typing in textarea, highlight without hijacking cursor.
    const isTypingInTextarea =
      typeof document !== 'undefined' && document.activeElement === textareaRef.current;

    if (primary.kind === 'validation' || !isTypingInTextarea) {
      scrollToMarkedTarget('[data-active-error="true"]');
    }
  }, [errorMessage, errorLocations, scrollToMarkedTarget]);

  // Keep backdrop synced when value changes externally (e.g. Format or Paste)
  useEffect(() => {
    syncScroll();
  }, [value, syncScroll]);

  const handleNextMatch = useCallback(() => {
    if (searchMatches.length === 0) return;
    setActiveSearchIndex((prev) => (prev + 1) % searchMatches.length);
  }, [searchMatches.length]);

  const handlePrevMatch = useCallback(() => {
    if (searchMatches.length === 0) return;
    setActiveSearchIndex((prev) => (prev - 1 + searchMatches.length) % searchMatches.length);
  }, [searchMatches.length]);

  const handleEditActiveMatch = useCallback(() => {
    if (safeSearchIndex < 0) return;
    const match = searchMatches[safeSearchIndex];
    if (!match) return;
    focusAndSelectRange(match.start, match.end, '[data-active-search="true"]');
  }, [safeSearchIndex, searchMatches, focusAndSelectRange]);

  const handleJumpToError = useCallback((index) => {
    const loc = errorLocations[index];
    if (!loc) return;
    setActiveErrorIndex(index);
    focusAndSelectRange(loc.start, loc.end, '[data-active-error="true"]');
  }, [errorLocations, focusAndSelectRange]);

  const handleFormat = useCallback(() => {
    const res = formatJsonText(value);
    if (res.ok && res.formatted !== value) {
      if (onFormat) {
        onFormat(res.formatted);
      } else {
        onChange?.(res.formatted);
      }
      if (errorMessage) {
        scrollToMarkedTarget('[data-active-error="true"]');
      } else if (searchQuery) {
        scrollToMarkedTarget('[data-active-search="true"]');
      }
    }
  }, [value, onFormat, onChange, errorMessage, searchQuery, scrollToMarkedTarget]);

  const handleTextareaKeyDown = useCallback((e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }
  }, []);

  const handleSearchKeyDown = useCallback((e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || e.altKey) {
        handleEditActiveMatch();
      } else if (e.shiftKey) {
        handlePrevMatch();
      } else {
        handleNextMatch();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setSearchQuery('');
      textareaRef.current?.focus();
    }
  }, [handleEditActiveMatch, handleNextMatch, handlePrevMatch]);

  useImperativeHandle(
    ref,
    () => ({
      focusSearch: () => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      },
      jumpToKey: (keyPath) => {
        const found = findJsonKeyValueRange(value, keyPath);
        if (found) {
          setSearchQuery(found.leafKey);
          focusAndSelectRange(found.valueStart, found.valueEnd, '[data-active-search="true"]');
        } else if (keyPath) {
          setSearchQuery(String(keyPath));
        }
      },
    }),
    [value, focusAndSelectRange]
  );

  const activeMatch = safeSearchIndex >= 0 ? searchMatches[safeSearchIndex] : null;
  const lineCount = useMemo(() => (value ? value.split('\n').length : 0), [value]);

  return (
    <div data-testid={testId} className="flex flex-col gap-2 text-left">
      {/* Search, Navigation & Format Toolbar */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex-1 min-w-[170px] flex items-center gap-1.5 rounded-lg bg-background border border-border px-2 h-8 focus-within:border-accent transition-colors">
          <Search size={12} className="text-dim shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            data-testid="json-editor-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search key or value (Ctrl+F)..."
            aria-label="Search JSON configuration"
            className="w-full bg-transparent text-[11px] font-mono text-text placeholder:text-dim/70 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                searchInputRef.current?.focus();
              }}
              aria-label="Clear search"
              className="p-0.5 text-dim hover:text-text rounded cursor-pointer shrink-0"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {searchQuery && (
            <span
              data-testid="json-editor-match-count"
              className={cn(
                'px-2 h-8 inline-flex items-center rounded-lg border text-[10px] font-mono font-bold whitespace-nowrap',
                searchMatches.length > 0
                  ? 'border-amber-400/35 bg-amber-400/10 text-amber-300'
                  : 'border-red/35 bg-red/10 text-red'
              )}
            >
              {searchMatches.length > 0
                ? `${safeSearchIndex + 1}/${searchMatches.length}${activeMatch ? ` · Ln ${activeMatch.line}` : ''}`
                : '0 matches'}
            </span>
          )}

          <button
            type="button"
            data-testid="json-editor-prev-match"
            onClick={handlePrevMatch}
            disabled={searchMatches.length === 0}
            title="Previous match (Shift+Enter)"
            aria-label="Previous search match"
            className="h-8 w-7 inline-flex items-center justify-center rounded-lg border border-border bg-background text-dim hover:text-text hover:border-border-hover disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            <ChevronUp size={13} />
          </button>
          <button
            type="button"
            data-testid="json-editor-next-match"
            onClick={handleNextMatch}
            disabled={searchMatches.length === 0}
            title="Next match (Enter)"
            aria-label="Next search match"
            className="h-8 w-7 inline-flex items-center justify-center rounded-lg border border-border bg-background text-dim hover:text-text hover:border-border-hover disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            <ChevronDown size={13} />
          </button>

          {searchMatches.length > 0 && (
            <button
              type="button"
              data-testid="json-editor-edit-match"
              onClick={handleEditActiveMatch}
              title="Select active match in editor (Ctrl+Enter)"
              className="h-8 px-2 inline-flex items-center gap-1 rounded-lg border border-accent/40 bg-accent/10 text-[10.5px] font-bold text-accent hover:bg-accent/20 cursor-pointer transition-colors whitespace-nowrap"
            >
              <Crosshair size={11} />
              <span>Select</span>
            </button>
          )}

          <button
            type="button"
            data-testid="json-editor-format-btn"
            onClick={handleFormat}
            disabled={!canFormat}
            title="Pretty-print JSON with line breaks"
            className="h-8 px-2 inline-flex items-center gap-1 rounded-lg border border-border bg-background text-[10.5px] font-semibold text-dim hover:text-text hover:border-border-hover disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors whitespace-nowrap"
          >
            <Code2 size={12} />
            <span>Format</span>
          </button>
        </div>
      </div>

      {/* Synchronized Highlight Backdrop + Editable Textarea */}
      <div
        className={cn(
          'relative rounded-xl border bg-background overflow-hidden transition-all',
          errorMessage
            ? 'border-red/45 focus-within:border-red focus-within:ring-2 focus-within:ring-red/30'
            : isValid
              ? 'border-green/40 focus-within:border-green focus-within:ring-2 focus-within:ring-green/25'
              : 'border-border focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/30'
        )}
      >
        <div
          ref={backdropRef}
          aria-hidden="true"
          data-testid="json-editor-backdrop"
          className="pointer-events-none select-none absolute inset-0 z-0 overflow-y-scroll overflow-x-hidden p-2.5 font-mono text-xs leading-5 whitespace-pre-wrap break-words text-transparent"
        >
          {highlightSegments.map((seg, idx) => {
            if (seg.kind === 'plain' && !seg.isActiveSearch && !seg.isActiveError) {
              return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
            }
            return (
              <mark
                key={idx}
                data-active-search={seg.isActiveSearch ? 'true' : undefined}
                data-active-error={seg.isActiveError ? 'true' : undefined}
                className={SEGMENT_CLASS_BY_KIND[seg.kind] || 'bg-transparent text-transparent'}
              >
                {seg.text}
              </mark>
            );
          })}
          {'\n '}
        </div>

        <textarea
          ref={textareaRef}
          data-testid="json-editor-textarea"
          value={value}
          onChange={(e) => onChange?.(e.target.value)}
          onScroll={syncScroll}
          onKeyDown={handleTextareaKeyDown}
          placeholder={placeholder}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoFocus={autoFocus}
          className="relative z-10 block w-full h-56 sm:h-64 overflow-y-scroll overflow-x-hidden bg-transparent p-2.5 font-mono text-xs leading-5 whitespace-pre-wrap break-words text-text caret-text placeholder:text-dim/60 focus:outline-none resize-y"
        />
      </div>

      {/* Status + Interactive Click-to-Jump Error Locator */}
      <div className="flex flex-col gap-1.5 min-h-[20px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {errorMessage ? (
            <span
              data-testid="json-editor-error-text"
              className="text-[10.5px] text-red font-bold flex items-start gap-1.5 leading-snug"
            >
              <AlertTriangle size={12} className="shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </span>
          ) : (
            statusContent
          )}

          {lineCount > 0 && (
            <span className="text-[9.5px] font-mono text-dim shrink-0">
              {lineCount} {lineCount === 1 ? 'line' : 'lines'}
            </span>
          )}
        </div>

        {errorLocations.length > 0 && (
          <div
            data-testid="json-editor-error-jumps"
            className="flex flex-wrap items-center gap-1.5"
          >
            {errorLocations.map((loc, idx) => {
              const isActive = idx === safeErrorIndex;
              return (
                <button
                  key={loc.id}
                  type="button"
                  data-testid={`json-editor-error-jump-${idx}`}
                  onClick={() => handleJumpToError(idx)}
                  className={cn(
                    'inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-mono font-bold transition-colors cursor-pointer',
                    isActive
                      ? 'border-red/60 bg-red/20 text-red'
                      : 'border-red/30 bg-red/10 text-red/90 hover:bg-red/20'
                  )}
                >
                  <Crosshair size={11} className="shrink-0" />
                  <span>
                    Jump to Ln {loc.line}
                    {loc.label ? ` · ${loc.label}` : ''}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});
