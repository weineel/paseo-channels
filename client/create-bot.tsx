import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Image, Modal, ScrollView, View } from 'react-native';
import { openExternalUrl, useSubscription, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsRow } from '@getpaseo/plugin/client/ui';
import type { SubscriptionEvent } from '@getpaseo/plugin';
import type { Channel, Credentials } from '../shared/channel.ts';
import { botCreationUrls } from '../shared/channel-fields.ts';
import { botCreation } from '../shared/rpc.ts';
import { useSettingsTranslation } from './i18n.ts';

const hints = {
  feishu: 'createFeishu',
  dingtalk: 'createDingtalk',
  telegram: 'createTelegram',
  discord: 'createDiscord',
} as const;

type Appearance = { web: boolean; colors: PluginSurfaceProps['theme']['colors'] };

function CreationDialog({ web, colors, close, children }: Appearance & { close(): void; children: ReactNode }) {
  const { t } = useSettingsTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const content = (
    <>
      {children}
      <SettingsAction label="" actionLabel={t('cancel')} onPress={close} />
    </>
  );
  const style = { backgroundColor: colors.surface0, borderRadius: 12, padding: 16 };
  if (web)
    return (
      <dialog
        ref={dialog}
        aria-label={t('createBot')}
        onCancel={close}
        style={{
          ...style,
          width: 380,
          maxWidth: '85%',
          color: colors.foreground,
          border: '1px solid ' + colors.border,
        }}
      >
        {content}
      </dialog>
    );
  return (
    <Modal visible transparent onRequestClose={close}>
      <View style={{ flex: 1, justifyContent: 'center', padding: 16, backgroundColor: '#0006' }}>
        <ScrollView accessibilityViewIsModal style={{ ...style, flexGrow: 0 }}>
          {content}
        </ScrollView>
      </View>
    </Modal>
  );
}

function CreationLink({ label, url, manual }: { label: string; url: string; manual?: boolean }) {
  const { t } = useSettingsTranslation();
  const [failed, setFailed] = useState(false);
  return (
    <SettingsAction
      label={label}
      actionLabel={t(manual ? 'manualCreation' : 'openCreation')}
      error={failed ? t('openFailed') : undefined}
      onPress={async () => {
        setFailed(false);
        try {
          await openExternalUrl(url);
        } catch {
          setFailed(true);
        }
      }}
    />
  );
}

const creationErrors = {
  expired: 'creationExpired',
  denied: 'creationDenied',
  failed: 'creationFailed',
  credentialsUnavailable: 'credentialsUnavailable',
} as const;

type Draft = { name: string; onFill(credentials: Credentials): void };

function CreationCode({
  web,
  channel,
  name,
  onFill,
  retry,
}: Draft & {
  web: boolean;
  channel: 'feishu' | 'telegram';
  retry(): void;
}) {
  const { t } = useSettingsTranslation();
  const [event, setEvent] = useState<SubscriptionEvent<typeof botCreation>>();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const subscription = useSubscription(botCreation, { channel, name }, (result) => {
    if (!active.current) return;
    if (result.kind === 'credentials') {
      if (channel === 'feishu') onFill({ appId: result.appId, appSecret: result.appSecret });
    } else setEvent(result);
  });
  if (
    event?.kind === 'error' ||
    subscription.status === 'error' ||
    (subscription.status === 'closed' && channel === 'feishu')
  ) {
    const reason = event?.kind === 'error' ? event.reason : event?.kind === 'code' ? 'credentialsUnavailable' : 'failed';
    return (
      <SettingsAction
        label={t(creationErrors[reason])}
        actionLabel={t('retry')}
        onPress={retry}
      />
    );
  }
  if (event?.kind !== 'code') return <SettingsRow label={t('preparingCode')} />;
  return (
    <>
      {web ? (
        <img
          src={event.image}
          alt={t('creationCode')}
          style={{ display: 'block', margin: '12px auto', width: 260, maxWidth: '100%' }}
        />
      ) : (
        <Image
          source={{ uri: event.image }}
          accessibilityLabel={t('creationCode')}
          style={{ alignSelf: 'center', width: 240, height: 240 }}
        />
      )}
      {channel === 'feishu' && <CreationLink label={t('creationCode')} url={event.url} />}
    </>
  );
}

export function CreateBot({
  channel,
  busy,
  hasInput,
  web,
  colors,
  name,
  onFill,
}: Appearance &
  Draft & {
    channel: Channel;
    busy: boolean;
    hasInput: boolean;
  }) {
  const { t } = useSettingsTranslation();
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<'confirm' | 'create'>();
  const url = botCreationUrls[channel];
  return (
    <>
      <SettingsAction
        label={t(channel)}
        actionLabel={t('createBot')}
        disabled={busy}
        onPress={() => {
          setStep(hasInput ? 'confirm' : 'create');
        }}
      />
      {step && (
        <CreationDialog web={web} colors={colors} close={() => setStep(undefined)}>
          {step === 'confirm' ? (
            <SettingsAction
              label={t('replaceBotCredentials')}
              actionLabel={t('continueCreation')}
              onPress={() => setStep('create')}
            />
          ) : (
            <>
              <SettingsRow label={t(channel)} hint={t(hints[channel])} />
              {(channel === 'telegram' || channel === 'feishu') && (
                <CreationCode
                  key={attempt}
                  web={web}
                  channel={channel}
                  name={name}
                  retry={() => setAttempt((value) => value + 1)}
                  onFill={(credentials) => {
                    setStep(undefined);
                    onFill(credentials);
                  }}
                />
              )}
              <CreationLink label={t('createBot')} url={url} manual={channel === 'feishu'} />
            </>
          )}
        </CreationDialog>
      )}
    </>
  );
}
