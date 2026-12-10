import { useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import { Icon, ScrollView, SettingsAction } from '@getpaseo/plugin/client/ui';
import { useSettingsTranslation } from './i18n.ts';
import { SettingsDropdown } from './searchable-select.tsx';

const wideLayoutMinWidth = 720;

const layoutStyles = `
  .paseo-channels-view { container-type: inline-size; min-width: 0; }
  .paseo-channels-view--workspace { flex: 1; height: 100%; min-height: 0; }
  .paseo-channels-layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .paseo-channels-view--workspace > .paseo-channels-layout {
    height: 100%; grid-template-rows: auto minmax(0, 1fr);
  }
  .paseo-channels-controls { border: 1px solid var(--channels-border); border-radius: 8px; padding: 8px; }
  .paseo-channels-pane { min-width: 0; }
  .paseo-channels-view--workspace .paseo-channels-pane { overflow-y: auto; padding: 0 12px 8px; }
  .paseo-channels-choices { display: none; }
  .paseo-channels-select-row {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 8px;
  }
  .paseo-channels-compact { min-width: 0; }
  @container (min-width: ${wideLayoutMinWidth}px) {
    .paseo-channels-layout { grid-template-columns: minmax(170px, 220px) minmax(0, 1fr); gap: 16px; }
    .paseo-channels-view--workspace > .paseo-channels-layout { grid-template-rows: minmax(0, 1fr); }
    .paseo-channels-controls {
      display: flex; flex-direction: column; align-self: start; position: sticky; top: 0;
      min-height: 180px; height: min(58vh, 580px); box-sizing: border-box;
    }
    .paseo-channels-view--workspace .paseo-channels-controls {
      height: auto; min-height: 0; align-self: stretch; position: static;
    }
    .paseo-channels-choices { display: flex; flex: 1; flex-direction: column; gap: 4px; overflow-y: auto; }
    .paseo-channels-select-row { display: block; margin-top: 8px; }
    .paseo-channels-compact { display: none; }
  }
`;

type ConnectionChoice = { value: string; label: string; status: string; online: boolean };

export function ConnectionLayout({
  surface,
  workspace,
  connections,
  selectedId,
  disabled,
  resourceStatus,
  confirmingSwitch,
  onRetry,
  onSelect,
  onNew,
  onKeepEditing,
  onDiscard,
  children,
}: {
  surface: PluginSurfaceProps;
  workspace: boolean;
  connections: ConnectionChoice[];
  selectedId: string;
  disabled: boolean;
  resourceStatus: 'loading' | 'failed' | 'ready';
  confirmingSwitch: boolean;
  onRetry(): void;
  onSelect(id: string): void;
  onNew(): void;
  onKeepEditing(): void;
  onDiscard(): void;
  children: ReactNode;
}) {
  const { t } = useSettingsTranslation();
  const { colors } = surface.theme;
  const [wideNativeLayout, setWideNativeLayout] = useState(false);
  const isWeb = surface.layout.platform === 'web';
  const statusColor = (online: boolean) => online ? colors.statusSuccess : colors.foregroundMuted;
  const compactMenu = connections.length ? (
    <SettingsDropdown
      surface={surface}
      label={t('botConnections')}
      value={selectedId}
      options={selectedId ? connections : [{ value: '', label: t('newBotConnection') }, ...connections]}
      onValueChange={onSelect}
      disabled={disabled}
    />
  ) : null;
  const add = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('newConnection')}
      disabled={disabled}
      onPress={onNew}
      style={{
        alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6,
        minHeight: isWeb ? 36 : 44, paddingHorizontal: 10, borderWidth: 1, borderColor: colors.border,
        borderRadius: 8, backgroundColor: colors.surface1, opacity: disabled ? 0.55 : 1,
      }}
    >
      <Icon name="Plus" size={14} color={colors.foreground} />
      <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: '600' }}>{t('newConnection')}</Text>
    </Pressable>
  );
  const feedback = (
    <>
      {resourceStatus === 'loading' && <Text style={{ color: colors.foregroundMuted }}>{t('loadingConnections')}</Text>}
      {resourceStatus === 'failed' && (
        <SettingsAction label={t('resourceFailed')} actionLabel={t('retry')} onPress={onRetry} />
      )}
      {confirmingSwitch && (
        <View role="alert" style={{ gap: 6, marginTop: 8, padding: 8, borderRadius: 8, backgroundColor: colors.surface1 }}>
          <Text style={{ color: colors.foreground, fontSize: 13 }}>{t('unsavedConnection')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 10 }}>
            <Pressable accessibilityRole="button" onPress={onKeepEditing} style={{ paddingVertical: 6 }}>
              <Text style={{ color: colors.foreground }}>{t('continueEditing')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={onDiscard} style={{ paddingVertical: 6 }}>
              <Text style={{ color: colors.statusDanger }}>{t('discardChanges')}</Text>
            </Pressable>
          </View>
        </View>
      )}
    </>
  );
  if (!isWeb) {
    return (
      <View
        onLayout={({ nativeEvent }) => setWideNativeLayout(nativeEvent.layout.width >= wideLayoutMinWidth)}
        style={{ flexDirection: wideNativeLayout ? 'row' : 'column', flex: workspace ? 1 : undefined, gap: wideNativeLayout ? 16 : 12 }}
      >
        <View style={wideNativeLayout ? {
          width: '28%', minWidth: 170, maxWidth: 220, gap: 8, padding: 8,
          alignSelf: workspace ? 'stretch' : 'flex-start',
          borderWidth: 1, borderColor: colors.border, borderRadius: 8,
        } : { gap: 6, paddingHorizontal: workspace ? 12 : 0, paddingTop: workspace ? 12 : 0 }}>
          {wideNativeLayout ? (
            <ScrollView
              style={workspace ? { flex: 1 } : { maxHeight: 420 }}
              contentContainerStyle={{ gap: 4 }}
            >
              {connections.map(({ value, label, status, online }) => {
                const selected = value === selectedId;
                return (
                  <Pressable
                    key={value}
                    accessibilityRole="button"
                    accessibilityLabel={`${label}, ${status}`}
                    accessibilityState={{ selected, disabled }}
                    disabled={disabled}
                    onPress={() => onSelect(value)}
                    style={{
                      minHeight: 44, padding: 8, gap: 3,
                      backgroundColor: selected ? colors.surface2 : colors.surface0,
                      borderWidth: 1, borderColor: selected ? colors.border : 'transparent', borderRadius: 8,
                      opacity: disabled ? 0.55 : 1,
                    }}
                  >
                    <Text numberOfLines={1} style={{ color: colors.foreground, fontWeight: '600' }}>{label}</Text>
                    <Text style={{ color: statusColor(online), fontSize: 12 }}>{status}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : compactMenu}
          {add}
          {feedback}
        </View>
        {workspace ? (
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 12 }}>
            {children}
          </ScrollView>
        ) : (
          <View style={wideNativeLayout ? { flex: 1, minWidth: 0 } : undefined}>{children}</View>
        )}
      </View>
    );
  }
  return (
    <div
      className={`paseo-channels-view${workspace ? ' paseo-channels-view--workspace' : ''}`}
      style={{ ['--channels-border' as string]: colors.border }}
    >
      <style>{layoutStyles}</style>
      <div className="paseo-channels-layout">
        <aside className="paseo-channels-controls" aria-label={t('botConnections')}>
          <div className="paseo-channels-choices">
            {connections.map(({ value, label, status, online }) => {
              const selected = value === selectedId;
              return (
                <button
                  key={value}
                  type="button"
                  aria-label={label}
                  aria-description={status}
                  aria-current={selected || undefined}
                  disabled={disabled}
                  onClick={() => onSelect(value)}
                  style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'flex-start', flexShrink: 0,
                    minWidth: 0, padding: 8, gap: 3, textAlign: 'start', font: 'inherit',
                    backgroundColor: selected ? colors.surface2 : colors.surface0,
                    border: `1px solid ${selected ? colors.border : 'transparent'}`, borderRadius: 8,
                    opacity: disabled ? 0.55 : 1,
                    cursor: disabled ? 'default' : 'pointer',
                  }}
                >
                  <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: colors.foreground, fontWeight: 600 }}>{label}</span>
                  <span style={{ color: statusColor(online), fontSize: 12 }}>{status}</span>
                </button>
              );
            })}
          </div>
          <div className="paseo-channels-select-row">
            <div className="paseo-channels-compact">{compactMenu}</div>
            {add}
          </div>
          {feedback}
        </aside>
        <div className="paseo-channels-pane">{children}</div>
      </div>
    </div>
  );
}
