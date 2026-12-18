import { useId } from 'react';
import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import { SettingsCard, SettingsInput, SettingsRow, SettingsSection } from '@getpaseo/plugin/client/ui';
import type { Channel, Credentials } from '../shared/channel.ts';
import { channelFields } from '../shared/channel-fields.ts';
import { useSettingsTranslation } from './i18n.ts';

export function CredentialFields({
  channel,
  configured,
  values,
  onChange,
  surface,
}: {
  channel: Channel;
  configured: boolean;
  values: Credentials;
  onChange(key: string, value: string): void;
  surface: PluginSurfaceProps;
}) {
  const { t } = useSettingsTranslation();
  const hintId = useId();
  const title = t(configured ? 'credentialsConfigured' : 'botCredentials');
  const hint = configured ? t('credentialsConfiguredHint') : undefined;
  const inputs = channelFields[channel].map((field) => (
    <SettingsInput
      key={channel + field.key}
      label={field.label}
      initialValue={values[field.key]}
      secureTextEntry={field.secret}
      onChangeText={(value) => onChange(field.key, value)}
    />
  ));
  if (surface.layout.platform !== 'web') {
    return (
      <SettingsSection title={title}>
        <SettingsCard>
          {hint && <SettingsRow label={hint} />}
          {inputs}
        </SettingsCard>
      </SettingsSection>
    );
  }
  const { colors } = surface.theme;
  return (
    <fieldset
      aria-describedby={hint ? hintId : undefined}
      style={{
        minWidth: 0,
        margin: '8px 12px 10px',
        padding: '0 0 2px',
        border: `1px solid ${colors.border}`,
        borderRadius: 8,
        backgroundColor: colors.surface0,
      }}
    >
      <legend
        style={{
          paddingInline: 6,
          marginInlineStart: 6,
          color: colors.foreground,
          fontSize: 13,
          fontWeight: 600,
        }}
      >
        {title}
      </legend>
      {hint && (
        <p id={hintId} style={{ margin: '3px 12px 0', color: colors.foregroundMuted, fontSize: 12 }}>
          {hint}
        </p>
      )}
      {inputs}
    </fieldset>
  );
}
