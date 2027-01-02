import React, { useMemo, useState, useRef, useCallback } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ChevronDown, Check, Search, X } from 'lucide-react';
import { cn } from './utils';
import { shouldIgnoreTapClick } from '../../utils/tapGuard.js';

const EMPTY_VALUE_SENTINEL = '__branded_select_empty__';

const encodeVal = (v) => {
  const s = v === undefined || v === null ? '' : String(v);
  return s === '' ? EMPTY_VALUE_SENTINEL : s;
};

const decodeVal = (v) => (v === EMPTY_VALUE_SENTINEL ? '' : v);

const extractTextFromNode = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractTextFromNode).join('');
  if (React.isValidElement(node)) return extractTextFromNode(node.props?.children);
  return '';
};

const parseChildrenToItems = (children) => {
  const groups = [];
  let flatBuffer = [];

  const flushFlat = () => {
    if (flatBuffer.length > 0) {
      groups.push({ groupLabel: null, items: flatBuffer });
      flatBuffer = [];
    }
  };

  const walk = (nodes) => {
    React.Children.forEach(nodes, (child) => {
      if (!React.isValidElement(child)) return;

      if (child.type === React.Fragment) {
        walk(child.props.children);
        return;
      }

      if (child.type === 'optgroup') {
        flushFlat();
        const groupItems = [];
        React.Children.forEach(child.props.children, (opt) => {
          if (!React.isValidElement(opt) || opt.type !== 'option') return;
          const label = extractTextFromNode(opt.props.children);
          const rawVal = opt.props.value !== undefined ? opt.props.value : label;
          groupItems.push({
            value: String(rawVal),
            label: label || String(rawVal),
            disabled: Boolean(opt.props.disabled || child.props.disabled),
          });
        });
        if (groupItems.length > 0) {
          groups.push({
            groupLabel: child.props.label || null,
            items: groupItems,
          });
        }
        return;
      }

      if (child.type === 'option') {
        const label = extractTextFromNode(child.props.children);
        const rawVal = child.props.value !== undefined ? child.props.value : label;
        flatBuffer.push({
          value: String(rawVal),
          label: label || String(rawVal),
          disabled: Boolean(child.props.disabled),
        });
      }
    });
  };

  walk(children);
  flushFlat();
  return groups;
};

const normalizeOptionsToGroups = (options, children) => {
  if (Array.isArray(options)) {
    const groupedMap = new Map();
    const order = [];
    for (const opt of options) {
      if (opt === null || opt === undefined) continue;
      const item =
        typeof opt === 'string' || typeof opt === 'number'
          ? { value: String(opt), label: String(opt), disabled: false, group: null }
          : {
              value: opt.value !== undefined && opt.value !== null ? String(opt.value) : '',
              label: opt.label !== undefined && opt.label !== null ? String(opt.label) : String(opt.value ?? ''),
              description: opt.description,
              meta: opt.meta,
              recencyNote: opt.recencyNote,
              timelineKind: opt.timelineKind,
              keywords: opt.keywords,
              disabled: Boolean(opt.disabled),
              group: opt.group || null,
            };
      const key = item.group || '__default__';
      if (!groupedMap.has(key)) {
        groupedMap.set(key, { groupLabel: item.group, items: [] });
        order.push(key);
      }
      groupedMap.get(key).items.push(item);
    }
    return order.map((k) => groupedMap.get(k));
  }
  return parseChildrenToItems(children);
};

const SIZE_CLASSES = {
  xs: 'min-h-[28px] px-2 py-1 text-[11px] rounded-lg',
  sm: 'min-h-[34px] sm:min-h-[32px] px-2.5 py-1 text-xs rounded-lg',
  md: 'min-h-[38px] px-3 py-2 text-xs rounded-xl',
};

/**
 * Fully branded, theme-aware dropdown select built on Radix DropdownMenu.
 * Drop-in replacement for native <select>: accepts either `options` array or
 * JSX <option>/<optgroup> children, and fires standard onChange({ target: { value } }).
 * Set `searchable` to display a sticky live-search bar inside the popover.
 */
export const BrandedSelect = React.forwardRef(
  (
    {
      id,
      name,
      value,
      defaultValue,
      onChange,
      onValueChange,
      options,
      children,
      placeholder = 'Select…',
      disabled = false,
      size = 'sm',
      className,
      contentClassName,
      align = 'start',
      sideOffset = 5,
      prefixIcon: PrefixIcon,
      searchable = false,
      wrapLabelOnMobile = false,
      wrapLabel = false,
      searchPlaceholder = 'Search…',
      emptyMessage = 'No options available',
      error = false,
      warning = false,
      title,
      'aria-label': ariaLabel,
      'data-testid': dataTestId,
      onFocus,
      onBlur,
      onClick,
      onPointerDown,
      ...rest
    },
    ref,
  ) => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const searchInputRef = useRef(null);
    const triggerNodeRef = useRef(null);

    const setTriggerRef = useCallback(
      (node) => {
        triggerNodeRef.current = node;
        if (typeof ref === 'function') {
          ref(node);
        } else if (ref && typeof ref === 'object') {
          ref.current = node;
        }
      },
      [ref],
    );

    const groups = useMemo(() => normalizeOptionsToGroups(options, children), [options, children]);

    const flatItems = useMemo(() => groups.flatMap((g) => g.items), [groups]);

    const visibleGroups = useMemo(() => {
      if (!searchable) return groups;
      const q = query.trim().toLowerCase();
      if (!q) return groups;
      const tokens = q.split(/\s+/).filter(Boolean);
      const out = [];
      for (const g of groups) {
        const groupText = String(g.groupLabel || '').toLowerCase();
        const matchedItems = g.items.filter((item) => {
          const haystack = `${item.label} ${item.description || ''} ${item.keywords || ''} ${groupText}`.toLowerCase();
          return tokens.every((tok) => haystack.includes(tok));
        });
        if (matchedItems.length > 0) {
          out.push({ ...g, items: matchedItems });
        }
      }
      return out;
    }, [groups, searchable, query]);

    const visibleCount = useMemo(
      () => visibleGroups.reduce((sum, g) => sum + g.items.length, 0),
      [visibleGroups],
    );

    const currentValue = value !== undefined && value !== null
      ? String(value)
      : defaultValue !== undefined && defaultValue !== null
        ? String(defaultValue)
        : '';

    const selectedItem = useMemo(
      () => flatItems.find((item) => item.value === currentValue) || null,
      [flatItems, currentValue],
    );

    const handleOpenChange = (nextOpen) => {
      setOpen(nextOpen);
      if (!nextOpen && query) {
        setQuery('');
      }
    };

    const handleSelectValue = (encodedNext) => {
      const nextVal = decodeVal(encodedNext);
      if (typeof onValueChange === 'function') {
        onValueChange(nextVal);
      }
      if (typeof onChange === 'function') {
        onChange({
          target: { value: nextVal, name, id },
          currentTarget: { value: nextVal, name, id },
        });
      }
    };

    const encodedCurrent = encodeVal(currentValue);

    return (
      <DropdownMenu.Root modal={false} open={open} onOpenChange={handleOpenChange}>
        <DropdownMenu.Trigger asChild disabled={disabled}>
          <button
            ref={setTriggerRef}
            id={id}
            name={name}
            type="button"
            disabled={disabled}
            title={title || selectedItem?.label || placeholder}
            aria-label={ariaLabel}
            data-testid={dataTestId}
            data-branded-select="true"
            onFocus={onFocus}
            onBlur={onBlur}
            onPointerDown={(e) => {
              onPointerDown?.(e);
              if (!disabled && e.button === 0 && !e.ctrlKey) {
                // Prevent Radix DropdownMenu.Trigger from opening immediately on pointerdown,
                // which otherwise causes touch-scrolls starting over a select to pop open the menu.
                e.preventDefault();
              }
            }}
            onClick={(e) => {
              onClick?.(e);
              if (disabled || shouldIgnoreTapClick(e)) return;
              if (
                typeof document !== 'undefined' &&
                document.activeElement instanceof HTMLElement &&
                document.activeElement !== triggerNodeRef.current
              ) {
                document.activeElement.blur();
              }
              handleOpenChange(!open);
            }}
            className={cn(
              'group inline-flex items-center justify-between gap-2 w-full border text-left font-semibold text-text',
              'bg-surface/95 border-border/85 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]',
              'transition-[background-color,border-color,box-shadow,color] duration-150',
              'hover:border-border-hover hover:bg-surface-elevated/65',
              'focus:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30',
              'data-[state=open]:border-accent/80 data-[state=open]:bg-surface-elevated/75 data-[state=open]:ring-2 data-[state=open]:ring-accent/20',
              'disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer select-none min-w-0',
              error && 'border-red/70 hover:border-red focus-visible:border-red focus-visible:ring-red/25',
              !error && warning && 'border-amber/65 hover:border-amber focus-visible:border-amber focus-visible:ring-amber/25',
              SIZE_CLASSES[size] || SIZE_CLASSES.sm,
              wrapLabelOnMobile && "strategy-name-select",
              wrapLabel && "h-auto whitespace-normal",
              className,
            )}
            {...rest}
          >
            <span className="flex items-center gap-1.5 min-w-0 flex-1">
              {PrefixIcon && <PrefixIcon size={13} className="shrink-0 text-dim group-data-[state=open]:text-accent transition-colors" />}
              <span className={cn('min-w-0', wrapLabel ? 'whitespace-normal [overflow-wrap:anywhere]' : 'truncate', wrapLabelOnMobile && 'strategy-name', !selectedItem && 'text-dim font-medium')}>
                {selectedItem ? selectedItem.label : placeholder}
              </span>
            </span>
            <ChevronDown
              size={size === 'xs' ? 12 : 14}
              aria-hidden="true"
              className="shrink-0 text-dim/85 transition-transform duration-200 ease-[var(--ease-out-expo)] group-hover:text-text group-data-[state=open]:rotate-180 group-data-[state=open]:text-accent"
            />
          </button>
        </DropdownMenu.Trigger>

        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align={align}
            sideOffset={sideOffset}
            collisionPadding={10}
            onPointerDownOutside={(e) => {
              if (
                triggerNodeRef.current &&
                e.target instanceof Node &&
                triggerNodeRef.current.contains(e.target)
              ) {
                e.preventDefault();
              }
            }}
            onCloseAutoFocus={(e) => {
              if (searchable) e.preventDefault();
            }}
            className={cn(
              'z-[140] min-w-[var(--radix-dropdown-menu-trigger-width)] max-w-[min(92vw,420px)]',
              'max-h-[min(360px,var(--radix-dropdown-menu-content-available-height))] flex flex-col overflow-hidden',
              'rounded-xl border border-border/90 bg-surface text-text',
              'shadow-[0_18px_42px_-12px_rgba(0,0,0,0.55),0_0_0_1px_rgba(255,255,255,0.04)]',
              'animate-in fade-in zoom-in-95 slide-in-from-top-1 duration-150',
              contentClassName,
            )}
          >
            {searchable && (
              <div
                className="p-1.5 border-b border-border/60 bg-surface shrink-0"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <div className="relative flex items-center">
                  <Search size={13} className="absolute left-2.5 text-dim pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        if (query) {
                          e.stopPropagation();
                          setQuery('');
                        }
                        return;
                      }
                      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') {
                        e.stopPropagation();
                      }
                    }}
                    placeholder={searchPlaceholder}
                    aria-label={searchPlaceholder}
                    className="w-full h-8 pl-8 pr-7 rounded-lg bg-background/80 border border-border/70 text-xs text-text placeholder:text-dim/65 focus:outline-none focus:border-accent"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        searchInputRef.current?.focus();
                      }}
                      aria-label="Clear search"
                      className="absolute right-2 p-0.5 rounded text-dim hover:text-text cursor-pointer"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="overflow-y-auto overscroll-contain p-1.5 flex-1 min-h-0">
              {visibleCount === 0 ? (
                <div className="px-3 py-3 text-xs text-dim text-center">
                  {query ? `No matches for "${query}"` : emptyMessage}
                </div>
              ) : (
                <DropdownMenu.RadioGroup value={encodedCurrent} onValueChange={handleSelectValue}>
                  {visibleGroups.map((group, gIdx) => (
                    <React.Fragment key={group.groupLabel || `group-${gIdx}`}>
                      {gIdx > 0 && (
                        <DropdownMenu.Separator className="my-1 h-px bg-border/60" />
                      )}
                      {group.groupLabel && (
                        <DropdownMenu.Label className="px-2.5 pt-1.5 pb-1 text-[10px] font-bold uppercase tracking-wider text-dim/80 select-none">
                          {group.groupLabel}
                        </DropdownMenu.Label>
                      )}
                      {group.items.map((item, idx) => (
                        <DropdownMenu.RadioItem
                          key={`${group.groupLabel || 'g'}-${item.value}-${idx}`}
                          value={encodeVal(item.value)}
                          disabled={item.disabled}
                          className={cn(
                            'relative flex items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-text/90',
                            'outline-none select-none cursor-pointer transition-colors duration-100',
                            'data-[highlighted]:bg-accent/12 data-[highlighted]:text-text',
                            'data-[state=checked]:bg-accent/15 data-[state=checked]:text-accent data-[state=checked]:font-semibold',
                            'data-[disabled]:opacity-40 data-[disabled]:pointer-events-none',
                          )}
                        >
                          <div className="flex flex-col min-w-0 flex-1">
                            <span className={cn("leading-snug", wrapLabel ? "whitespace-normal [overflow-wrap:anywhere]" : "truncate", wrapLabelOnMobile && "strategy-name")}>{item.label}</span>
                            {item.meta ? (
                              <>
                                <span className="text-[10px] text-dim font-mono font-normal truncate mt-0.5">
                                  {item.meta}
                                </span>
                                {item.recencyNote && (
                                  <span
                                    className={cn(
                                      'inline-flex items-center gap-1 text-[10px] font-mono tabular-nums font-medium mt-0.5',
                                      item.timelineKind === 'added'
                                        ? 'text-accent'
                                        : item.timelineKind === 'active'
                                          ? 'text-green'
                                          : item.timelineKind === 'tested' || item.timelineKind === 'used'
                                            ? 'text-amber'
                                            : 'text-dim/90',
                                    )}
                                  >
                                    <span
                                      aria-hidden="true"
                                      className={cn(
                                        'w-1.5 h-1.5 rounded-full shrink-0',
                                        item.timelineKind === 'added'
                                          ? 'bg-accent'
                                          : item.timelineKind === 'active'
                                            ? 'bg-green'
                                            : item.timelineKind === 'tested' || item.timelineKind === 'used'
                                              ? 'bg-amber'
                                              : 'bg-dim/50',
                                      )}
                                    />
                                    <span className="whitespace-normal leading-tight">{item.recencyNote}</span>
                                  </span>
                                )}
                              </>
                            ) : (
                              item.description && (
                                <span className="text-[10px] text-dim font-mono font-normal truncate mt-0.5">
                                  {item.description}
                                </span>
                              )
                            )}
                          </div>
                          <DropdownMenu.ItemIndicator className="shrink-0 flex items-center justify-center">
                            <Check size={14} strokeWidth={2.5} className="text-accent" />
                          </DropdownMenu.ItemIndicator>
                        </DropdownMenu.RadioItem>
                      ))}
                    </React.Fragment>
                  ))}
                </DropdownMenu.RadioGroup>
              )}
            </div>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    );
  },
);

BrandedSelect.displayName = 'BrandedSelect';

export default BrandedSelect;
