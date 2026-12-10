import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import {
  FlatList,
  Icon,
  Modal,
  SettingsAction,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
} from '@getpaseo/plugin/client/ui';

type SelectOption<Value extends string> = { value: Value; label: string; keywords?: string };

type SettingsDropdownProps<Value extends string> = {
  surface: PluginSurfaceProps;
  label: string;
  hint?: string;
  value: Value;
  options: readonly SelectOption<Value>[];
  onValueChange(value: Value): void;
  disabled?: boolean;
};

type SearchableSelectProps<Value extends string> = SettingsDropdownProps<Value> & {
  searchPlaceholder: string;
  noResults: string;
};

const styles = `
  .paseo-channels-search-picker-trigger {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    min-height: 32px;
    max-width: min(180px, 48vw);
    padding: 0 10px;
    border: 1px solid var(--picker-border);
    border-radius: 999px;
    background: var(--picker-surface);
    color: var(--picker-text);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .paseo-channels-search-picker-trigger span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .paseo-channels-search-picker-trigger:disabled { cursor: default; opacity: .55; }
  .paseo-channels-search-picker-trigger:focus-visible,
  .paseo-channels-search-picker input:focus-visible {
    outline: 2px solid var(--picker-accent);
    outline-offset: 2px;
  }
  .paseo-channels-search-picker {
    position: fixed;
    inset: auto;
    box-sizing: border-box;
    margin: 0;
    padding: 6px;
    border: 1px solid var(--picker-border);
    border-radius: 8px;
    background: var(--picker-surface);
    color: var(--picker-text);
    box-shadow: 0 4px 16px rgb(0 0 0 / 20%);
    font: inherit;
    font-size: 13px;
  }
  .paseo-channels-search-picker:popover-open { display: flex; flex-direction: column; }
  .paseo-channels-search-picker input {
    box-sizing: border-box;
    width: 100%;
    min-height: 32px;
    flex-shrink: 0;
    margin-bottom: 4px;
    padding: 0 8px;
    border: 1px solid var(--picker-border);
    border-radius: 4px;
    background: var(--picker-highlight);
    color: var(--picker-text);
    font: inherit;
  }
  .paseo-channels-search-picker input::placeholder { color: var(--picker-muted); }
  .paseo-channels-search-picker [role=listbox] { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
  .paseo-channels-search-picker [role=option] {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 30px;
    padding: 6px 8px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: inherit;
    text-align: start;
    font: inherit;
    cursor: pointer;
  }
  .paseo-channels-search-picker [role=option] span { flex: 1; overflow-wrap: anywhere; }
  .paseo-channels-search-picker [data-active=true] { background: var(--picker-highlight); }
  .paseo-channels-search-picker [role=status] { padding: 8px; color: var(--picker-muted); }
`;

function filterOptions<Value extends string>(options: readonly SelectOption<Value>[], query: string) {
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return options.filter(({ value, label, keywords }) => {
    const searchable = `${label} ${value} ${keywords ?? ''}`.toLocaleLowerCase();
    return terms.every((term) => searchable.includes(term));
  });
}

function positionPopup(popup: HTMLDivElement, trigger: HTMLButtonElement, minWidth: number) {
  const viewport = window.visualViewport;
  const viewportLeft = viewport?.offsetLeft ?? 0;
  const viewportTop = viewport?.offsetTop ?? 0;
  const viewportWidth = viewport?.width ?? window.innerWidth;
  const viewportHeight = viewport?.height ?? window.innerHeight;
  const viewportBottom = viewportTop + viewportHeight;
  const anchor = trigger.getBoundingClientRect();
  if (popup.matches(':popover-open') && (anchor.bottom < viewportTop || anchor.top > viewportBottom)) {
    popup.hidePopover();
    return;
  }
  const margin = 8;
  const gap = 4;
  const width = Math.min(Math.max(anchor.width, minWidth), viewportWidth - margin * 2);
  const rightmostLeft = viewportLeft + viewportWidth - width - margin;
  const below = viewportBottom - anchor.bottom - gap - margin;
  const above = anchor.top - viewportTop - gap - margin;
  const showBelow = below >= 320 || below >= above;
  popup.style.width = `${width}px`;
  popup.style.left = `${Math.max(viewportLeft + margin, Math.min(anchor.right - width, rightmostLeft))}px`;
  popup.style.maxHeight = `${Math.min(360, Math.max(0, showBelow ? below : above))}px`;
  popup.style.top = showBelow ? `${anchor.bottom + gap}px` : 'auto';
  popup.style.bottom = showBelow ? 'auto' : `${window.innerHeight - anchor.top + gap}px`;
}

function WebSettingsDropdown<Value extends string>({
  surface, label, hint, value, options, onValueChange, disabled, search,
}: SettingsDropdownProps<Value> & { search?: { placeholder: string; noResults: string } }) {
  const id = useId();
  const popupId = `${id}-menu`;
  const listId = `${id}-choices`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeValue, setActiveValue] = useState<Value>();
  const results = search ? filterOptions(options, query) : options;
  const minPopupWidth = search ? 256 : 200;
  const activeIndex = Math.max(0, results.findIndex((option) => option.value === activeValue));
  const displayedValue = options.find((option) => option.value === value)?.label ?? value;
  const { colors } = surface.theme;
  const palette = {
    '--picker-border': colors.border,
    '--picker-surface': colors.surface1,
    '--picker-highlight': colors.surface2,
    '--picker-text': colors.foreground,
    '--picker-muted': colors.foregroundMuted,
    '--picker-accent': colors.accent,
  } as CSSProperties;

  useEffect(() => {
    if (!open) return;
    const popup = popupRef.current;
    const trigger = triggerRef.current;
    if (!popup || !trigger) return;
    if (disabled) {
      popup.hidePopover();
      return;
    }
    const reposition = (event: Event) => {
      if (event.target instanceof Node && popup.contains(event.target)) return;
      positionPopup(popup, trigger, minPopupWidth);
    };
    const viewport = window.visualViewport;
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition);
    viewport?.addEventListener('resize', reposition);
    viewport?.addEventListener('scroll', reposition);
    return () => {
      window.removeEventListener('scroll', reposition, true);
      window.removeEventListener('resize', reposition);
      viewport?.removeEventListener('resize', reposition);
      viewport?.removeEventListener('scroll', reposition);
    };
  }, [open, disabled, minPopupWidth]);

  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const active = list?.children.item(activeIndex);
    if (!list || !active) return;
    const viewport = list.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    if (row.top < viewport.top) list.scrollTop -= viewport.top - row.top;
    if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
  }, [open, activeIndex, query]);

  function choose(value: Value) {
    popupRef.current?.hidePopover();
    triggerRef.current?.focus({ preventScroll: true });
    onValueChange(value);
  }

  function handleSelectionKey(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      popupRef.current?.hidePopover();
      triggerRef.current?.focus({ preventScroll: true });
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = Math.min(results.length - 1, Math.max(0, activeIndex + step));
      setActiveValue(results[nextIndex]?.value);
    } else if (!search && (event.key === 'Home' || event.key === 'End')) {
      event.preventDefault();
      setActiveValue(results[event.key === 'Home' ? 0 : results.length - 1]?.value);
    } else if (event.key === 'Enter' || (!search && event.key === ' ')) {
      event.preventDefault();
      const option = results[activeIndex];
      if (option) choose(option.value);
    }
  }

  return (
    <SettingsRow label={label} hint={hint}>
      <style>{styles}</style>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        className="paseo-channels-search-picker-trigger"
        style={search ? palette : { ...palette, maxWidth: 'min(260px, 56vw)' }}
        disabled={disabled}
        title={displayedValue}
        popoverTarget={popupId}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          popupRef.current?.showPopover();
        }}
      >
        <span>{displayedValue}</span>
        <Icon name="ChevronDown" size={14} color={colors.foregroundMuted} />
      </button>
      <div
        id={popupId}
        ref={popupRef}
        popover="auto"
        className="paseo-channels-search-picker"
        style={palette}
        onBeforeToggle={(event) => {
          if (event.newState !== 'open') return;
          setQuery('');
          setActiveValue(value);
          if (triggerRef.current) positionPopup(event.currentTarget, triggerRef.current, minPopupWidth);
        }}
        onToggle={(event) => {
          const visible = event.currentTarget.matches(':popover-open');
          setOpen(visible);
          if (visible) (searchRef.current ?? listRef.current)?.focus({ preventScroll: true });
        }}
        onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== triggerRef.current) {
            event.currentTarget.hidePopover();
          }
        }}
      >
        {search && (
          <input
            ref={searchRef}
            type="search"
            aria-label={search.placeholder}
            aria-controls={listId}
            aria-activedescendant={open && results.length ? `${listId}-${activeIndex}` : undefined}
            placeholder={search.placeholder}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setActiveValue(undefined);
            }}
            onKeyDown={handleSelectionKey}
          />
        )}
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label}
          aria-activedescendant={!search && open && results.length ? `${listId}-${activeIndex}` : undefined}
          tabIndex={search ? undefined : -1}
          onKeyDown={search ? undefined : handleSelectionKey}
        >
          {results.map((option, index) => (
            <button
              key={option.value}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={option.value === value}
              data-active={index === activeIndex}
              type="button"
              tabIndex={-1}
              onMouseMove={() => setActiveValue(option.value)}
              onClick={() => choose(option.value)}
            >
              <span>{option.label}</span>
              {option.value === value && <Icon name="Check" size={14} color={colors.accent} />}
            </button>
          ))}
        </div>
        {search && !results.length && <div role="status">{search.noResults}</div>}
      </div>
    </SettingsRow>
  );
}

function ModalSearchableSelect<Value extends string>({
  label, hint, value, options, onValueChange, disabled, searchPlaceholder, noResults,
}: SearchableSelectProps<Value>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const results = filterOptions(options, query);
  return (
    <>
      <SettingsAction
        label={label}
        hint={hint}
        actionLabel={options.find((option) => option.value === value)?.label ?? value}
        disabled={disabled}
        onPress={() => {
          setQuery('');
          setOpen(true);
        }}
      />
      <Modal title={label} open={open && !disabled} onOpenChange={setOpen}>
        <Modal.Content scrollable={false}>
          <SettingsInput label={searchPlaceholder} onChangeText={setQuery} />
          {results.length ? (
            <FlatList
              data={results}
              keyExtractor={(option) => option.value}
              keyboardShouldPersistTaps="handled"
              style={{ flexGrow: 0, maxHeight: 360 }}
              renderItem={({ item }) => (
                <SettingsAction
                  label={item.value === value ? '✓' : ''}
                  actionLabel={item.label}
                  onPress={() => {
                    setOpen(false);
                    onValueChange(item.value);
                  }}
                />
              )}
            />
          ) : <SettingsRow label={noResults} />}
        </Modal.Content>
      </Modal>
    </>
  );
}

function supportsWebPopover(surface: PluginSurfaceProps) {
  return surface.layout.platform === 'web' && typeof HTMLElement !== 'undefined' && 'showPopover' in HTMLElement.prototype;
}

export function SettingsDropdown<Value extends string>({ surface, ...props }: SettingsDropdownProps<Value>) {
  if (supportsWebPopover(surface)) return <WebSettingsDropdown surface={surface} {...props} />;
  return <SettingsSelect {...props} />;
}

export function SearchableSelect<Value extends string>({ searchPlaceholder, noResults, ...props }: SearchableSelectProps<Value>) {
  if (supportsWebPopover(props.surface)) {
    return <WebSettingsDropdown {...props} search={{ placeholder: searchPlaceholder, noResults }} />;
  }
  return <ModalSearchableSelect {...props} searchPlaceholder={searchPlaceholder} noResults={noResults} />;
}
