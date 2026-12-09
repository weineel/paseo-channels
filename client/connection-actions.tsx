import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection } from '@getpaseo/plugin/client/ui';
import { useSettingsTranslation } from './i18n.ts';

type Action = {
  title: string;
  description: string;
  onPress(): void;
  disabled?: boolean;
  tone?: 'primary' | 'danger';
};

// Paseo wraps plugin settings in a display: contents error boundary on desktop and compact Web.
// Flatten the one remaining wrapper so the footer shares the Details section's flex column.
const footerPlacement = `
  [style*="display: contents"] > div:has(> [data-paseo-channel-actions]) {
    display: contents;
  }
`;

export function ConnectionActions({
  surface,
  busy,
  editingRule,
  existing,
  confirmingRemoval,
  setConfirmingRemoval,
  error,
  onBack,
  onSave,
  onRemove,
}: {
  surface: PluginSurfaceProps;
  busy: boolean;
  editingRule: boolean;
  existing: boolean;
  confirmingRemoval: boolean;
  setConfirmingRemoval(value: boolean): void;
  error?: string;
  onBack(): void;
  onSave(): void;
  onRemove(): void;
}) {
  const { t } = useSettingsTranslation();
  const removalHint = t('removeConnectionHint');
  const ruleHint = editingRule ? t('finishEditingRule') : undefined;
  const title = t('connectionActions');
  const actions: Action[] = confirmingRemoval
    ? [
        {
          title: t('cancelRemoval'),
          description: t('keepConnection'),
          onPress: () => setConfirmingRemoval(false),
        },
        { title: t('confirmRemove'), description: removalHint, tone: 'danger', onPress: onRemove },
      ]
    : [
        ...(existing
          ? [
              {
                title: t('remove'),
                description: t('removeConnection'),
                tone: 'danger' as const,
                onPress: () => setConfirmingRemoval(true),
              },
            ]
          : []),
        { title: t('returnToList'), description: t('discardChanges'), onPress: onBack },
        {
          title: t('saveConnection'),
          description: ruleHint ?? t('applySettings'),
          disabled: editingRule,
          tone: 'primary',
          onPress: onSave,
        },
      ];
  if (surface.layout.platform !== 'web') {
    return (
      <SettingsSection title={title}>
        <SettingsCard>
          {error && <SettingsRow label={error} />}
          {actions.map((action) => (
            <SettingsAction
              key={action.title}
              label={action.description}
              actionLabel={action.title}
              disabled={busy || action.disabled}
              onPress={action.onPress}
            />
          ))}
        </SettingsCard>
      </SettingsSection>
    );
  }

  const { colors } = surface.theme;
  const hint = confirmingRemoval ? removalHint : ruleHint;
  return (
    <section
      aria-label={title}
      data-paseo-channel-actions=""
      style={{
        position: 'sticky',
        bottom: 0,
        zIndex: 1,
        order: 1,
        flexShrink: 0,
        marginTop: 8,
        padding: '8px 12px',
        border: `1px solid ${colors.border}`,
        borderRadius: 8,
        backgroundColor: colors.surface1,
        fontSize: 13,
      }}
    >
      <style>{footerPlacement}</style>
      {hint && <div style={{ color: colors.foregroundMuted, marginBottom: 6 }}>{hint}</div>}
      {error && <div role="alert" style={{ color: colors.statusDanger, marginBottom: 6 }}>{error}</div>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8 }}>
        {actions.map(({ title, tone, onPress, disabled: unavailable }) => {
          const disabled = busy || unavailable;
          const primary = tone === 'primary';
          const danger = tone === 'danger';
          return (
            <button
              key={title}
              type="button"
              disabled={disabled}
              onClick={onPress}
              style={{
                minWidth: 0,
                minHeight: 36,
                marginInlineEnd: danger && !confirmingRemoval ? 'auto' : undefined,
                padding: '6px 12px',
                border: `1px solid ${primary ? colors.accent : colors.border}`,
                borderRadius: 999,
                backgroundColor: primary ? colors.accent : colors.surface1,
                color: primary ? colors.accentForeground : danger ? colors.statusDanger : colors.foreground,
                fontFamily: 'inherit',
                fontSize: 'inherit',
                fontWeight: 600,
                cursor: disabled ? 'default' : 'pointer',
                opacity: disabled ? 0.55 : 1,
              }}
            >
              {title}
            </button>
          );
        })}
      </div>
    </section>
  );
}
