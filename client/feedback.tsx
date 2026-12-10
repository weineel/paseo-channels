import type { PluginSurfaceProps } from '@getpaseo/plugin/client';
import {
  SettingsCard,
  SettingsInput,
  SettingsSection,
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
import { SettingsDropdown } from './searchable-select.tsx';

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
            <SettingsDropdown
              surface={surface}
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
            <SettingsDropdown
              surface={surface}
              label={t('progressDetail')}
              value={connection.progressDetail ?? defaultFeedbackSettings.progressDetail}
              options={[
                { value: 'stages', label: t('stagesOnly') },
                { value: 'tools', label: t('stagesAndTools') },
              ] as const}
              onValueChange={(progressDetail) => onChange({ progressDetail })}
            />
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
            <SettingsDropdown
              surface={surface}
              label={t('acknowledgement')}
              value={receiptMode}
              options={receiptOptions}
              onValueChange={(receiptFeedback) => onChange({ receiptFeedback })}
            />
            {receiptMode === 'reaction' && (
              <SettingsDropdown
                surface={surface}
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
