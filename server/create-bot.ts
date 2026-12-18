import qr from 'qrcode-generator';
import type { SubscriptionEvent, SubscriptionInput } from '@getpaseo/plugin';
import type { PluginSubscriptionContext } from '@getpaseo/plugin/server';
import type { botCreation } from '../shared/rpc.ts';
import { botCreationUrls } from '../shared/channel-fields.ts';
import { messageScopes } from '../shared/feishu-permissions.ts';

function creationCode(url: string) {
  const code = qr(0, 'M');
  code.addData(url);
  code.make();
  return { kind: 'code' as const, url, image: code.createDataURL(4) };
}

export async function createBot(
  input: SubscriptionInput<typeof botCreation>,
  { push, signal }: Pick<PluginSubscriptionContext<SubscriptionEvent<typeof botCreation>>, 'push' | 'signal'>,
  registerApp: typeof import('@larksuiteoapi/node-sdk').registerApp,
) {
  if (signal.aborted) return;
  if (input.channel === 'telegram') return push(creationCode(botCreationUrls.telegram));
  let codeReady = false;
  const delivery = new AbortController();
  try {
    const result = await registerApp({
      signal: AbortSignal.any([signal, delivery.signal]),
      createOnly: true,
      appPreset: { name: input.name.trim() || 'Paseo' },
      addons: {
        preset: false,
        scopes: { tenant: messageScopes },
        events: { items: { tenant: ['im.message.receive_v1'] } },
        callbacks: { items: ['card.action.trigger'] },
      },
      onQRCodeReady({ url }) {
        if (signal.aborted) return;
        const target = new URL(url);
        if (target.protocol !== 'https:' || !target.hostname.endsWith('.feishu.cn'))
          throw new Error('Invalid creation URL');
        void push(creationCode(url)).catch(() => delivery.abort());
        codeReady = true;
      },
    });
    if (!signal.aborted)
      await push({ kind: 'credentials', appId: result.client_id, appSecret: result.client_secret });
  } catch (error) {
    if (signal.aborted) return;
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    const fallback = codeReady ? 'credentialsUnavailable' : 'failed';
    const reason = code === 'expired_token' ? 'expired' : code === 'access_denied' ? 'denied' : fallback;
    await push({ kind: 'error', reason });
  }
}
