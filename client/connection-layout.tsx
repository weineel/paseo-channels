import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, findNodeHandle, Image, Modal, Pressable, Text, View } from 'react-native';
import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import { Icon, ScrollView, SettingsAction } from '@getpaseo/plugin/client/ui';
import { useSettingsTranslation } from './i18n.ts';

const wideLayoutMinWidth = 720;
const connectionChoiceMinWidth = 168;
const choiceGap = 6;
const controlsPadding = 8;
const avatarSize = 28;
const avatarRetryDelayMs = 30_000;

const layoutStyles = `
  .paseo-channels-view { position: relative; container-type: inline-size; min-width: 0; }
  .paseo-channels-view--workspace { flex: 1; height: 100%; min-height: 0; container-type: size; }
  .paseo-channels-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .paseo-channels-view--workspace > .paseo-channels-layout {
    height: 100%; overflow-y: auto; align-content: start;
  }
  .paseo-channels-controls {
    display: flex; flex-direction: column; gap: 8px; min-width: 0;
    border: 1px solid var(--channels-border); border-radius: 8px; padding: ${controlsPadding}px;
  }
  .paseo-channels-choices {
    display: grid; gap: ${choiceGap}px;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, ${connectionChoiceMinWidth}px), 1fr));
  }
  .paseo-channels-pane { min-width: 0; padding-top: 8px; }
  .paseo-channels-view--workspace .paseo-channels-pane { padding: 12px 12px 8px; }
  .paseo-channels-choice {
    display: flex; min-width: 0; flex: none;
    border: 1px solid var(--channels-border); border-radius: 8px; background: var(--channels-surface);
  }
  .paseo-channels-choice[data-selected="true"] { background: var(--channels-selected); }
  .paseo-channels-choice button, .paseo-channels-new, .paseo-channels-dialog button {
    font: inherit; cursor: pointer;
  }
  .paseo-channels-choice button:disabled, .paseo-channels-new:disabled { cursor: default; opacity: .55; }
  .paseo-channels-choice-select {
    display: flex; flex: 1; gap: 7px; align-items: center; min-width: 0; min-height: 46px;
    padding: 6px 4px 6px 7px; border: 0; border-radius: 8px; background: transparent;
    color: var(--channels-foreground); text-align: start;
  }
  .paseo-channels-choice-copy {
    display: grid; place-items: center; align-self: center; flex: 0 0 30px; min-height: 36px;
    padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--channels-muted);
    margin-inline-end: 2px;
  }
  .paseo-channels-choice-copy:hover:not(:disabled) { background: var(--channels-surface-raised); }
  .paseo-channels-choice-text { display: grid; gap: 3px; min-width: 0; overflow-wrap: anywhere; }
  .paseo-channels-choice-name { font-size: 13px; font-weight: 600; }
  .paseo-channels-choice-status { font-size: 12px; line-height: 1.25; color: var(--channels-muted); }
  .paseo-channels-choice[data-online="true"] .paseo-channels-choice-status { color: var(--channels-online); }
  .paseo-channels-avatar {
    position: relative; display: grid; place-items: center; flex: 0 0 ${avatarSize}px;
    width: ${avatarSize}px; height: ${avatarSize}px; overflow: hidden; border-radius: 50%;
    box-sizing: border-box; border: 1px solid var(--channels-border);
    background: var(--channels-avatar); color: var(--channels-foreground); font-size: 13px; font-weight: 600;
  }
  .paseo-channels-avatar img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .paseo-channels-new {
    display: flex; align-self: flex-start; align-items: center; justify-content: center; gap: 6px;
    min-height: 36px; padding: 6px 10px; border: 1px solid var(--channels-border); border-radius: 8px;
    background: var(--channels-surface-raised); color: var(--channels-foreground); font-size: 13px; font-weight: 600;
  }
  .paseo-channels-confirmation {
    position: absolute; z-index: 3; display: grid; place-items: center; overflow: hidden;
    box-sizing: border-box; padding: 12px; background: rgb(0 0 0 / 48%);
  }
  .paseo-channels-dialog {
    display: grid; gap: 16px; box-sizing: border-box; width: min(100%, 380px); max-height: 100%;
    overflow-y: auto; padding: 16px; border: 1px solid var(--channels-border); border-radius: 12px;
    background: var(--channels-surface-raised); color: var(--channels-foreground);
    box-shadow: 0 8px 30px rgb(0 0 0 / 30%); font-size: 14px;
  }
  .paseo-channels-confirmation-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
  .paseo-channels-dialog button {
    padding: 6px 12px; min-height: 36px; border: 1px solid var(--channels-border); border-radius: 8px;
    background: var(--channels-surface); color: var(--channels-foreground); font-weight: 600;
  }
  .paseo-channels-dialog button:last-child { color: var(--channels-danger); }
  .paseo-channels-choice button:focus-visible, .paseo-channels-new:focus-visible,
  .paseo-channels-dialog button:focus-visible { outline: 2px solid var(--channels-focus); outline-offset: -2px; }

  @container (width < ${wideLayoutMinWidth}px) {
    .paseo-channels-controls {
      position: sticky; top: 0; z-index: 2; box-sizing: border-box;
      max-height: clamp(112px, 45dvh, 360px); background: var(--channels-surface);
    }
    .paseo-channels-view--workspace .paseo-channels-controls { max-height: clamp(112px, 45cqh, 360px); }
    .paseo-channels-choices { min-height: 0; overflow-y: auto; }
    .paseo-channels-new { flex-shrink: 0; }
    .paseo-channels-pane section { scroll-margin-block-start: calc(var(--channels-controls-height, 0px) + 8px); }
    .paseo-channels-pairing { scroll-margin-block-end: 64px; }
  }

  @container (min-width: ${wideLayoutMinWidth}px) {
    .paseo-channels-layout { grid-template-columns: minmax(170px, 220px) minmax(0, 1fr); gap: 16px; }
    .paseo-channels-view--workspace > .paseo-channels-layout {
      grid-template-rows: minmax(0, 1fr); overflow: visible; align-content: stretch;
    }
    .paseo-channels-view--workspace .paseo-channels-pane { min-height: 0; overflow-y: auto; }
    .paseo-channels-controls {
      align-self: start; position: sticky; top: 0; min-height: 180px; height: min(58vh, 580px); box-sizing: border-box;
    }
    .paseo-channels-view--workspace .paseo-channels-controls {
      height: auto; min-height: 0; align-self: stretch; position: static;
    }
    .paseo-channels-choices { display: flex; flex: 1; flex-direction: column; overflow-y: auto; }
    .paseo-channels-new { align-self: stretch; }
  }
`;

type ThemeColors = PluginSurfaceProps['theme']['colors'];
type ConnectionChoice = { value: string; label: string; status: string; online: boolean; avatarUrl?: string };

type ConnectionLayoutProps = {
  surface: PluginSurfaceProps;
  workspace: boolean;
  connections: ConnectionChoice[];
  selectedId: string;
  disabled: boolean;
  resourceStatus: 'loading' | 'failed' | 'ready';
  confirmingSwitch: boolean;
  onRetry(): void;
  onSelect(id: string): void;
  onCopy(id: string): void;
  onNew(): void;
  onKeepEditing(): void;
  onDiscard(): void;
  children: ReactNode;
};

function ConnectionAvatar({
  label, url, online, colors, web,
}: { label: string; url?: string; online: boolean; colors: ThemeColors; web?: boolean }) {
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const [failedUrl, setFailedUrl] = useState<string>();
  useEffect(() => {
    if (!url) setLoadedUrl(undefined);
    // Retry a failed image after a new connection comes online.
    if (!url || online) setFailedUrl(undefined);
  }, [url, online]);
  useEffect(() => {
    if (!online || !failedUrl || failedUrl !== url) return;
    const retry = setTimeout(() => setFailedUrl(undefined), avatarRetryDelayMs);
    return () => clearTimeout(retry);
  }, [failedUrl, url, online]);

  const initial = ([...label.trim()][0] ?? '?').toUpperCase();
  const displayed = url ? loadedUrl : undefined;
  const candidate = url && url !== displayed && url !== failedUrl ? url : undefined;
  const images = [displayed, candidate].filter((source): source is string => Boolean(source));
  if (web) {
    return (
      <span className="paseo-channels-avatar" aria-hidden="true">
        {!displayed && initial}
        {images.map((source) => (
          <img
            key={source}
            src={source}
            alt=""
            style={source === displayed ? undefined : { visibility: 'hidden' }}
            onLoad={() => setLoadedUrl(source)}
            onError={() => setFailedUrl(source)}
          />
        ))}
      </span>
    );
  }
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        width: avatarSize, height: avatarSize, flexShrink: 0, overflow: 'hidden',
        borderRadius: avatarSize / 2, borderWidth: 1, borderColor: colors.border,
        backgroundColor: colors.surface2, alignItems: 'center', justifyContent: 'center',
      }}
    >
      {!displayed && <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: '600' }}>{initial}</Text>}
      {images.map((source) => (
        <Image
          key={source}
          source={{ uri: source }}
          onLoad={() => setLoadedUrl(source)}
          onError={() => setFailedUrl(source)}
          style={{ position: 'absolute', width: avatarSize, height: avatarSize, opacity: source === displayed ? 1 : 0 }}
        />
      ))}
    </View>
  );
}

function ResourceFeedback({
  status, onRetry, color,
}: { status: ConnectionLayoutProps['resourceStatus']; onRetry(): void; color: string }) {
  const { t } = useSettingsTranslation();
  if (status === 'loading') return <Text role="status" style={{ color }}>{t('loadingConnections')}</Text>;
  if (status === 'failed') return <SettingsAction label={t('resourceFailed')} actionLabel={t('retry')} onPress={onRetry} />;
  return null;
}

function WebSwitchConfirmation({
  surface, trigger, onKeepEditing, onDiscard,
}: {
  surface: RefObject<HTMLDivElement | null>;
  trigger: RefObject<HTMLButtonElement | null>;
  onKeepEditing(): void;
  onDiscard(): void;
}) {
  const { t } = useSettingsTranslation();
  const labelId = useId();
  const overlay = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const discard = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const region = surface.current;
    const backdrop = overlay.current;
    const previousFocus = trigger.current;
    if (!region || !backdrop) return;

    // Settings can be taller than its host scroll viewport. Center inside the visible part of this view.
    const clips: { element: HTMLElement; clipX: boolean; clipY: boolean }[] = [];
    for (let element = region.parentElement; element; element = element.parentElement) {
      const style = getComputedStyle(element);
      const clipX = style.overflowX !== 'visible';
      const clipY = style.overflowY !== 'visible';
      if (clipX || clipY) clips.push({ element, clipX, clipY });
    }
    const viewport = window.visualViewport;
    const position = () => {
      const rect = region.getBoundingClientRect();
      const x = viewport?.offsetLeft ?? 0;
      const y = viewport?.offsetTop ?? 0;
      let left = Math.max(rect.left, x);
      let top = Math.max(rect.top, y);
      let right = Math.min(rect.right, x + (viewport?.width ?? window.innerWidth));
      let bottom = Math.min(rect.bottom, y + (viewport?.height ?? window.innerHeight));
      for (const { element, clipX, clipY } of clips) {
        const bounds = element.getBoundingClientRect();
        if (clipX) {
          const contentLeft = bounds.left + element.clientLeft;
          left = Math.max(left, contentLeft);
          right = Math.min(right, contentLeft + element.clientWidth);
        }
        if (clipY) {
          const contentTop = bounds.top + element.clientTop;
          top = Math.max(top, contentTop);
          bottom = Math.min(bottom, contentTop + element.clientHeight);
        }
      }
      Object.assign(backdrop.style, {
        top: `${top - rect.top}px`,
        left: `${left - rect.left}px`,
        width: `${Math.max(0, right - left)}px`,
        height: `${Math.max(0, bottom - top)}px`,
      });
    };

    position();
    keep.current?.focus({ preventScroll: true });
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position);
    resize?.observe(region);
    for (const { element } of clips) resize?.observe(element);
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    viewport?.addEventListener('resize', position);
    return () => {
      resize?.disconnect();
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
      viewport?.removeEventListener('resize', position);
      queueMicrotask(() => previousFocus?.focus({ preventScroll: true }));
    };
  }, [surface, trigger]);

  return (
    <div className="paseo-channels-confirmation" ref={overlay}>
      <div
        className="paseo-channels-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onKeepEditing();
          } else if (event.key === 'Tab') {
            event.preventDefault();
            (document.activeElement === keep.current ? discard : keep).current?.focus();
          }
        }}
      >
        <div id={labelId}>{t('unsavedConnection')}</div>
        <div className="paseo-channels-confirmation-actions">
          <button ref={keep} type="button" onClick={onKeepEditing}>{t('continueEditing')}</button>
          <button ref={discard} type="button" onClick={onDiscard}>{t('discardChanges')}</button>
        </div>
      </div>
    </div>
  );
}

function WebConnectionLayout({
  surface, workspace, connections, selectedId, disabled, resourceStatus, confirmingSwitch,
  onRetry, onSelect, onCopy, onNew, onKeepEditing, onDiscard, children,
}: ConnectionLayoutProps) {
  const { t } = useSettingsTranslation();
  const { colors } = surface.theme;
  const region = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const view = region.current;
    const tabs = controls.current;
    if (!view || !tabs) return;

    // Keep the form title below the sticky rows when opening a new or copied connection.
    const update = () => view.style.setProperty('--channels-controls-height', `${tabs.offsetHeight}px`);
    update();
    const resize = new ResizeObserver(update);
    resize.observe(tabs);
    return () => resize.disconnect();
  }, []);
  const palette = {
    '--channels-border': colors.border,
    '--channels-surface': colors.surface0,
    '--channels-surface-raised': colors.surface1,
    '--channels-selected': colors.surface2,
    '--channels-avatar': colors.surface2,
    '--channels-foreground': colors.foreground,
    '--channels-muted': colors.foregroundMuted,
    '--channels-online': colors.statusSuccess,
    '--channels-danger': colors.statusDanger,
    '--channels-focus': colors.accent,
  } as CSSProperties;
  return (
    <div
      ref={region}
      className={`paseo-channels-view${workspace ? ' paseo-channels-view--workspace' : ''}`}
      style={palette}
    >
      <style>{layoutStyles}</style>
      <div className="paseo-channels-layout" inert={confirmingSwitch}>
        <aside ref={controls} className="paseo-channels-controls" aria-label={t('botConnections')}>
          <div className="paseo-channels-choices">
            {connections.map(({ value, label, status, online, avatarUrl }) => {
              const selected = value === selectedId;
              const copyLabel = t('copyConnection', { name: label });
              return (
                <div key={value} className="paseo-channels-choice" data-selected={selected} data-online={online}>
                  <button
                    className="paseo-channels-choice-select"
                    type="button"
                    aria-label={label}
                    aria-description={status}
                    aria-current={selected || undefined}
                    disabled={disabled}
                    onClick={(event) => {
                      trigger.current = event.currentTarget;
                      onSelect(value);
                    }}
                  >
                    <ConnectionAvatar label={label} url={avatarUrl} online={online} colors={colors} web />
                    <span className="paseo-channels-choice-text">
                      <span className="paseo-channels-choice-name">{label}</span>
                      <span className="paseo-channels-choice-status">{status}</span>
                    </span>
                  </button>
                  <button
                    className="paseo-channels-choice-copy"
                    type="button"
                    aria-label={copyLabel}
                    title={copyLabel}
                    disabled={disabled}
                    onClick={(event) => {
                      trigger.current = event.currentTarget;
                      onCopy(value);
                    }}
                  >
                    <Icon name="Copy" size={14} color={colors.foregroundMuted} />
                  </button>
                </div>
              );
            })}
          </div>
          <button
            className="paseo-channels-new"
            type="button"
            disabled={disabled}
            onClick={(event) => {
              trigger.current = event.currentTarget;
              onNew();
            }}
          >
            <Icon name="Plus" size={14} color={colors.foreground} />
            {t('newConnection')}
          </button>
          <ResourceFeedback status={resourceStatus} onRetry={onRetry} color={colors.foregroundMuted} />
        </aside>
        <div className="paseo-channels-pane">{children}</div>
      </div>
      {confirmingSwitch && (
        <WebSwitchConfirmation surface={region} trigger={trigger} onKeepEditing={onKeepEditing} onDiscard={onDiscard} />
      )}
    </div>
  );
}

function NativeSwitchConfirmation({
  panel, colors, onKeepEditing, onDiscard,
}: {
  panel: RefObject<View | null>;
  colors: ThemeColors;
  onKeepEditing(): void;
  onDiscard(): void;
}) {
  const { t } = useSettingsTranslation();
  const keep = useRef<View>(null);
  const [region, setRegion] = useState<{ left: number; top: number; width: number; height: number }>();
  return (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={onKeepEditing}
      onShow={() => {
        const target = findNodeHandle?.(keep.current);
        if (target != null) AccessibilityInfo?.setAccessibilityFocus?.(target);
      }}
    >
      <View
        style={{ flex: 1 }}
        onLayout={({ nativeEvent }) => {
          const viewport = nativeEvent.layout;
          panel.current?.measureInWindow?.((x, y, width, height) => {
            const left = Math.max(0, x);
            const top = Math.max(0, y);
            const visibleWidth = Math.min(viewport.width, x + width) - left;
            const visibleHeight = Math.min(viewport.height, y + height) - top;
            setRegion(visibleWidth > 0 && visibleHeight > 0
              ? { left, top, width: visibleWidth, height: visibleHeight }
              : undefined);
          });
        }}
      >
        <View
          accessibilityViewIsModal
          role="dialog"
          onAccessibilityEscape={onKeepEditing}
          style={[
            region ? { position: 'absolute', ...region } : { flex: 1 },
            { alignItems: 'center', justifyContent: 'center', padding: 16, backgroundColor: 'rgba(0, 0, 0, .48)' },
          ]}
        >
          <ScrollView
            style={{
              width: '100%', maxWidth: 380, maxHeight: '100%', flexGrow: 0, backgroundColor: colors.surface1,
              borderWidth: 1, borderColor: colors.border, borderRadius: 12,
            }}
            contentContainerStyle={{ padding: 16, gap: 16 }}
          >
            <Text style={{ color: colors.foreground, fontSize: 14 }}>{t('unsavedConnection')}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
              <Pressable
                ref={keep}
                accessibilityRole="button"
                onPress={onKeepEditing}
                onAccessibilityEscape={onKeepEditing}
                style={{ justifyContent: 'center', minHeight: 44, paddingHorizontal: 12 }}
              >
                <Text style={{ color: colors.foreground, fontWeight: '600' }}>{t('continueEditing')}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={onDiscard}
                onAccessibilityEscape={onKeepEditing}
                style={{ justifyContent: 'center', minHeight: 44, paddingHorizontal: 12 }}
              >
                <Text style={{ color: colors.statusDanger, fontWeight: '600' }}>{t('discardChanges')}</Text>
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function NativeConnectionLayout({
  surface, workspace, connections, selectedId, disabled, resourceStatus, confirmingSwitch,
  onRetry, onSelect, onCopy, onNew, onKeepEditing, onDiscard, children,
}: ConnectionLayoutProps) {
  const { t } = useSettingsTranslation();
  const { colors } = surface.theme;
  const panel = useRef<View>(null);
  const [width, setWidth] = useState(0);
  const wide = width >= wideLayoutMinWidth;
  const availableWidth = width - 2 * controlsPadding;
  const columns = Math.max(1, Math.floor((availableWidth + choiceGap) / (connectionChoiceMinWidth + choiceGap)));
  const choiceWidth = Math.floor((availableWidth - (columns - 1) * choiceGap) / columns);
  const choices = (
    <View style={{ flexDirection: wide ? 'column' : 'row', flexWrap: wide ? 'nowrap' : 'wrap', gap: choiceGap }}>
      {connections.map(({ value, label, status, online, avatarUrl }) => {
        const selected = value === selectedId;
        return (
          <View
            key={value}
            style={{
              width: wide || columns === 1 ? '100%' : choiceWidth, flexDirection: 'row', alignItems: 'center',
              backgroundColor: selected ? colors.surface2 : colors.surface0,
              borderWidth: 1, borderColor: colors.border, borderRadius: 8,
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityHint={status}
              accessibilityState={{ selected, disabled }}
              disabled={disabled}
              onPress={() => onSelect(value)}
              style={{
                flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center',
                paddingStart: 7, paddingEnd: 4, paddingVertical: 6, gap: 7, opacity: disabled ? 0.55 : 1,
              }}
            >
              <ConnectionAvatar label={label} url={avatarUrl} online={online} colors={colors} />
              <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: '600' }}>{label}</Text>
                <Text style={{ color: online ? colors.statusSuccess : colors.foregroundMuted, fontSize: 12 }}>{status}</Text>
              </View>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('copyConnection', { name: label })}
              disabled={disabled}
              onPress={() => onCopy(value)}
              style={{ width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.55 : 1 }}
            >
              <Icon name="Copy" size={14} color={colors.foregroundMuted} />
            </Pressable>
          </View>
        );
      })}
    </View>
  );
  const content = (
    <View style={{ flexDirection: wide ? 'row' : 'column', flex: workspace ? 1 : undefined, gap: wide ? 16 : 12 }}>
      <View style={{
        gap: 8, padding: controlsPadding,
        width: wide ? '28%' : undefined, minWidth: wide ? 170 : undefined, maxWidth: wide ? 220 : undefined,
        maxHeight: workspace && !wide ? '45%' : undefined,
        alignSelf: wide && !workspace ? 'flex-start' : 'stretch',
        borderWidth: wide ? 1 : 0, borderColor: colors.border, borderRadius: 8,
      }}>
        {wide ? (
          <ScrollView style={workspace ? { flex: 1 } : { maxHeight: 420 }}>{choices}</ScrollView>
        ) : workspace ? (
          <ScrollView style={{ flexGrow: 0, flexShrink: 1 }}>{choices}</ScrollView>
        ) : choices}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('newConnection')}
          disabled={disabled}
          onPress={onNew}
          style={{
            alignSelf: wide ? 'stretch' : 'flex-start',
            alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6,
            minHeight: 44, paddingHorizontal: 10, borderWidth: 1, borderColor: colors.border,
            borderRadius: 8, backgroundColor: colors.surface1, opacity: disabled ? 0.55 : 1,
          }}
        >
          <Icon name="Plus" size={14} color={colors.foreground} />
          <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: '600' }}>{t('newConnection')}</Text>
        </Pressable>
        <ResourceFeedback status={resourceStatus} onRetry={onRetry} color={colors.foregroundMuted} />
      </View>
      {workspace ? (
        <ScrollView
          style={{ flex: 1, minWidth: 0 }}
          contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 12 }}
        >
          {children}
        </ScrollView>
      ) : (
        <View style={{ flex: wide ? 1 : undefined, minWidth: 0, paddingTop: 8 }}>{children}</View>
      )}
    </View>
  );
  return (
    <View
      ref={panel}
      collapsable={false}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      style={{ flex: workspace ? 1 : undefined }}
    >
      {content}
      {confirmingSwitch && (
        <NativeSwitchConfirmation panel={panel} colors={colors} onKeepEditing={onKeepEditing} onDiscard={onDiscard} />
      )}
    </View>
  );
}

export function ConnectionLayout(props: ConnectionLayoutProps) {
  return props.surface.layout.platform === 'web' ? <WebConnectionLayout {...props} /> : <NativeConnectionLayout {...props} />;
}
