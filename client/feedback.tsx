import type { CSSProperties } from 'react';
import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import {
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from '@getpaseo/plugin/client/ui';
import {
  defaultFeedbackSettings,
  defaultFeishuReceiptEmoji,
  defaultFeishuReceiptFeedback,
  feishuReceiptEmojis,
  type Connection,
} from '../shared/model.ts';
import { useSettingsTranslation } from './i18n.ts';

const progressDetailSelectStyles = `
  .paseo-channels-progress-detail {
    min-height: 32px;
    max-width: 100%;
    padding: 0 12px;
    border: 1px solid var(--detail-border);
    border-radius: 999px;
    background: var(--detail-control);
    color: var(--detail-text);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .paseo-channels-progress-detail:focus-visible {
    outline: 2px solid var(--detail-accent);
    outline-offset: 2px;
  }
  @supports (appearance: base-select) {
    .paseo-channels-progress-detail, .paseo-channels-progress-detail::picker(select) {
      appearance: base-select;
    }
    .paseo-channels-progress-detail::picker(select) {
      margin-top: 4px;
      padding: 4px;
      border: 1px solid var(--detail-border);
      border-radius: 8px;
      background: var(--detail-control);
      color: var(--detail-text);
      box-shadow: 0 4px 16px rgb(0 0 0 / 20%);
    }
    .paseo-channels-progress-detail::picker-icon { color: var(--detail-muted); }
    .paseo-channels-progress-detail option {
      padding: 6px 8px;
      border-radius: 4px;
    }
    .paseo-channels-progress-detail option:checked,
    .paseo-channels-progress-detail option:hover { background: var(--detail-highlight); }
    .paseo-channels-progress-detail option::checkmark {
      order: 1;
      margin-inline-start: auto;
      color: var(--detail-muted);
    }
  }
`;

export function FeedbackSettings({
  connection,
  surface,
  onChange,
}: {
  connection: Connection;
  surface: PluginSurfaceProps;
  onChange(patch: Partial<Connection>): void;
}) {
  const { t } = useSettingsTranslation();
  const progressEnabled = connection.progressEnabled ?? defaultFeedbackSettings.progressEnabled;
  const receiptMode = connection.receiptFeedback ?? defaultFeishuReceiptFeedback;
  const receiptOptions: { value: NonNullable<Connection['receiptFeedback']>; label: string }[] = [
    { value: 'reaction', label: t('receiptReaction') },
  ];
  if (progressEnabled || receiptMode === 'text') {
    receiptOptions.push({ value: 'text', label: t(progressEnabled ? 'receiptText' : 'receiptTextPaused') });
  }
  receiptOptions.push({ value: 'off', label: t('receiptOff') });
  const detailOptions = [
    { value: 'stages', label: t('stagesOnly') },
    { value: 'tools', label: t('stagesAndTools') },
  ] as const;
  const detailSelect = {
    label: t('progressDetail'),
    value: connection.progressDetail ?? defaultFeedbackSettings.progressDetail,
    options: detailOptions,
    onValueChange: (progressDetail: NonNullable<Connection['progressDetail']>) => onChange({ progressDetail }),
  };
  const { colors } = surface.theme;
  return (
    <SettingsSection title={t('progressAndReplies')}>
      <SettingsCard>
        <SettingsSwitch
          label={t('progressEnabled')}
          value={progressEnabled}
          onValueChange={(progressEnabled) => onChange({ progressEnabled })}
        />
        {progressEnabled && (
          <>
            <SettingsSelect
              label={t('answerPlacement')}
              value={connection.answerPlacement ?? defaultFeedbackSettings.answerPlacement}
              options={
                [
                  { value: 'progress', label: t('answerInProgress') },
                  { value: 'reply', label: t('answerInReply') },
                ] as const
              }
              onValueChange={(answerPlacement) => onChange({ answerPlacement })}
            />
            {surface.layout.platform === 'web' ? (
              <SettingsRow label={detailSelect.label}>
                <style>{progressDetailSelectStyles}</style>
                <select
                  aria-label={detailSelect.label}
                  className="paseo-channels-progress-detail"
                  style={{
                    '--detail-border': colors.border,
                    '--detail-control': colors.surface1,
                    '--detail-highlight': colors.surface2,
                    '--detail-text': colors.foreground,
                    '--detail-muted': colors.foregroundMuted,
                    '--detail-accent': colors.accent,
                  } as CSSProperties}
                  value={detailSelect.value}
                  onChange={(event) => {
                    const option = detailOptions.find(({ value }) => value === event.currentTarget.value);
                    if (option) detailSelect.onValueChange(option.value);
                  }}
                >
                  {detailOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </SettingsRow>
            ) : <SettingsSelect {...detailSelect} />}
            {connection.channel === 'dingtalk' && (
              <SettingsInput
                label={t('cardTemplateId')}
                hint={t('cardTemplateHint')}
                initialValue={connection.cardTemplateId}
                onChangeText={(cardTemplateId) => onChange({ cardTemplateId })}
              />
            )}
          </>
        )}
        {connection.channel === 'feishu' && (
          <>
            <SettingsSelect
              label={t('acknowledgement')}
              value={receiptMode}
              options={receiptOptions}
              onValueChange={(receiptFeedback) => onChange({ receiptFeedback })}
            />
            {receiptMode === 'reaction' && (
              <SettingsSelect
                label={t('reactionEmoji')}
                hint={t('reactionPermission')}
                value={connection.receiptEmoji ?? defaultFeishuReceiptEmoji}
                options={feishuReceiptEmojis.map(({ value }) => ({
                  value,
                  label: t(`emoji${value}`),
                }))}
                onValueChange={(receiptEmoji) => onChange({ receiptEmoji })}
              />
            )}
            {(receiptMode === 'reaction' || (receiptMode === 'text' && progressEnabled)) && (
              <SettingsSwitch
                label={t('removeStartReceipt')}
                value={connection.removeStartReceipt ?? defaultFeedbackSettings.removeStartReceipt}
                onValueChange={(removeStartReceipt) => onChange({ removeStartReceipt })}
              />
            )}
            <SettingsSwitch
              label={t('completionReaction')}
              hint={t('completionReactionHint')}
              value={connection.completionReaction ?? defaultFeedbackSettings.completionReaction}
              onValueChange={(completionReaction) => onChange({ completionReaction })}
            />
          </>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}
