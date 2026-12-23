import { createRoot } from 'react-dom/client';
import { PluginRpcProvider } from '../../node_modules/@getpaseo/plugin/dist/client/rpc-context.js';
import {
  PluginTranslationProvider,
  PluginTranslationRuntime,
} from '../../node_modules/@getpaseo/plugin/dist/client/translations.js';
import type {
  PluginClientContext,
  PluginSurfaceProps,
  PluginWorkspacePanelProps,
} from '@getpaseo/plugin/client';
import contribute from '../../index.client.tsx';
import { connection, type Catalog, type PublicConnection } from '../../shared/model.ts';
import { createBot } from '../../server/create-bot.ts';
import { botCreation, discoveriesRpc, feishuPermissionRpc, ownerNameRpc, pairRpc, recentSendersRpc, saveRpc, removeRpc } from '../../shared/rpc.ts';
import { feishuPermissionUrl } from '../../shared/feishu-permissions.ts';

const rows = new Map<string, PublicConnection>();
const root = document.getElementById('root')!;
const fixture = root.dataset.fixture;
const translations = new PluginTranslationRuntime({
  getLocale: () => root.dataset.locale ?? 'zh-CN',
  subscribe(listener) {
    const observer = new MutationObserver(listener);
    observer.observe(root, { attributes: true, attributeFilter: ['data-locale'] });
    return () => observer.disconnect();
  },
});
const surface: PluginSurfaceProps = {
  host: { id: 'host', label: 'Test host' },
  layout: { platform: 'web', compact: window.innerWidth < 600 },
  theme: {
    colors: {
      surface0: '#ffffff',
      surface1: '#f6f6f6',
      surface2: '#eaeaea',
      border: '#dedede',
      foreground: '#171717',
      foregroundMuted: '#525252',
      accent: '#1d4ed8',
      accentForeground: '#ffffff',
      statusSuccess: '#166534',
      statusWarning: '#854d0e',
      statusDanger: '#b91c1c',
    },
  },
};
if (fixture === 'connection-error' || fixture === 'dispatch-blocked') {
  rows.set('failed', {
    id: 'failed',
    channel: 'feishu',
    name: 'Failing bot',
    enabled: true,
    groups: [],
    dmOverrides: [],
    revision: 'failed',
    owner: null,
    hasCredentials: true,
    ...(fixture === 'connection-error'
      ? { status: 'error', connectionError: { stage: 'sdk', codes: ['MODULE_NOT_FOUND'] } }
      : { status: 'online', dispatchBlocked: true }),
  });
}
if (fixture === 'legacy-feishu' || fixture === 'route-review' || fixture === 'two-connections') {
  rows.set('legacy', {
    id: 'legacy',
    channel: 'feishu',
    name: '已有的飞书机器人',
    enabled: false,
    groups: fixture === 'route-review'
      ? []
      : [{ chatId: 'oc_test', members: ['ou_saved'], separateThreads: false }],
    dmOverrides: [],
    revision: 'legacy',
    owner: null,
    hasCredentials: false,
    status: 'disabled',
    ...(fixture === 'route-review' && {
      route: { kind: 'workspace', workspaceId: 'archived', launch: { kind: 'profile', profileId: 'qa' } },
      needsRouteReview: true,
    }),
  });
}
if (fixture === 'two-connections' || fixture === 'copy-connections') {
  rows.set('second', {
    id: 'second',
    channel: 'discord',
    name: '备用 Discord',
    enabled: false,
    groups: [],
    dmOverrides: [],
    revision: 'second',
    owner: null,
    hasCredentials: false,
    status: 'disabled',
  });
}
if (fixture === 'copy-connections') {
  rows.set('source', {
    id: 'source',
    channel: 'feishu',
    name: '项目答疑',
    enabled: true,
    progressEnabled: true,
    answerPlacement: 'reply',
    progressDetail: 'stages',
    receiptEmoji: 'THINKING',
    route: { kind: 'agent', agentId: 'a', share: true },
    groups: [{ chatId: 'oc_test', members: ['ou_saved'], separateThreads: false }],
    dmOverrides: [{ senderId: 'ou_saved', route: { kind: 'agent', agentId: 'a', share: false } }],
    revision: 'source',
    owner: 'ou_owner',
    hasCredentials: true,
    status: 'online',
  });
}
if (fixture === 'connection-tabs') {
  for (const [id, name, channel] of [
    ['feishu', '研发项目的飞书机器人', 'feishu'],
    ['dingtalk', '技术支持的钉钉机器人', 'dingtalk'],
    ['discord', 'Discord community team', 'discord'],
    ['telegram', 'Telegram support assistant', 'telegram'],
  ] as const) {
    rows.set(id, {
      id,
      channel,
      name,
      enabled: false,
      groups: [],
      dmOverrides: [],
      revision: id,
      owner: null,
      hasCredentials: true,
      status: 'disabled',
      ...(channel === 'discord' && {
        avatarUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=',
      }),
    });
  }
}
if (fixture === 'group-names') {
  rows.set('named-groups', {
    id: 'named-groups',
    channel: 'feishu',
    name: '群名验收机器人',
    enabled: true,
    groups: ['oc_test', 'oc_manual', 'oc_denied'].map((chatId) => ({ chatId, members: [], separateThreads: false })),
    dmOverrides: [],
    revision: 'groups',
    owner: 'ou_owner',
    hasCredentials: true,
    status: 'online',
  });
}
if (fixture === 'feishu-private-access' || fixture === 'feishu-slow-senders') {
  rows.set('private-test', {
    id: 'private-test',
    channel: 'feishu',
    name: '飞书私聊测试',
    enabled: true,
    route: { kind: 'agent', agentId: 'a', share: false },
    groups: [],
    dmOverrides: [{
      senderId: 'ou_saved',
      route: { kind: 'workspace', workspaceId: 'w', launch: { kind: 'profile', profileId: 'qa' } },
    }],
    revision: 'private-test',
    owner: 'ou_owner',
    hasCredentials: true,
    status: 'online',
  });
}
const catalog: Catalog = {
  agents: [{ id: 'a', name: '发布聊天', workspace: '研发', summary: 'Codex / O4' }],
  projects: [
    { id: 'p', name: '研发项目', git: true },
    { id: 'd', name: '目录项目', git: false },
  ],
  workspaces: [{ id: 'w', name: '研发工作区' }],
  providers: [{ id: 'codex', name: 'Codex' }],
  profiles: [{ id: 'qa', name: '测试助手', summary: 'Codex / Quick / Default' }],
};
if (fixture === 'large-catalog') {
  for (let number = 1; number <= 80; number += 1) {
    catalog.agents.push({
      id: `fixture-agent-${number}`,
      name: `验收聊天 ${number}`,
      workspace: '研发',
      summary: 'Codex / O4',
    });
    catalog.workspaces.push({ id: `fixture-workspace-${number}`, name: `验收工作区 ${number}` });
  }
}
let revision = 0;
let rejectNextPair = fixture === 'pair-once-fails';
const mutations: string[] = [];
async function invoke(method: string, input: unknown) {
  switch (method) {
    case 'paseo.catalog':
      return catalog;
    case 'paseo.options':
      return {
        models: [{ id: 'm', name: '模型一', thinking: [{ id: 'high', name: '高' }] }],
        modes: [{ id: 'ro', name: '只读' }],
      };
    case 'paseo.branches':
      return ['main', 'release'];
    case 'connections.discoveries': {
      if (fixture === 'group-names' && discoveriesRpc.input.parse(input).includeConfigured) {
        return [
          { chatId: 'oc_test', senderId: 'ou_test', name: '测试群' },
          { chatId: 'oc_manual', name: '手动配置的群' },
          { chatId: 'oc_denied', name: 'oc_denied' },
        ];
      }
      return [{ chatId: 'oc_test', senderId: 'ou_test', name: '测试群' }];
    }
    case 'connections.list':
      if (root.dataset.listUnavailable === 'true') throw new Error('Connection list temporarily unavailable');
      if (fixture === 'dispatch-blocked' && root.dataset.dispatchRecovered === 'true') {
        return [...rows.values()].map((row) => ({ ...row, dispatchBlocked: undefined }));
      }
      if (fixture === 'connection-tabs' && root.dataset.avatarOverride !== undefined) {
        return [...rows.values()].map((row) => row.id === 'discord'
          ? {
              ...row,
              status: 'online',
              avatarUrl: root.dataset.avatarOverride || undefined,
            }
          : row);
      }
      return [...rows.values()];
    case ownerNameRpc.name: {
      const { id } = ownerNameRpc.input.parse(input);
      const ownerId = rows.get(id)?.owner;
      return ownerId && root.dataset.ownerName ? { owner: { id: ownerId, name: root.dataset.ownerName } } : {};
    }
    case feishuPermissionRpc.name: {
      const { id } = feishuPermissionRpc.input.parse(input);
      if (id !== 'private-test') throw new Error('Unexpected connection');
      return { url: feishuPermissionUrl('cli_saved') };
    }
    case recentSendersRpc.name: {
      const { id, includeNames } = recentSendersRpc.input.parse(input);
      if (id !== 'private-test') throw new Error('Unexpected connection');
      if (includeNames === false) {
        return [
          { senderId: 'ou_recent', seenAt: 2 },
          { senderId: 'ou_unknown', seenAt: 1 },
          ...(root.dataset.senderNames === 'resolve' ? [{ senderId: 'ou_refreshed', seenAt: 0 }] : []),
        ];
      }
      if (fixture === 'feishu-slow-senders') {
        const result = root.dataset.senderNames ?? await new Promise<string>((resolve) => {
          const observer = new MutationObserver(() => {
            observer.disconnect();
            resolve(root.dataset.senderNames!);
          });
          observer.observe(root, { attributes: true, attributeFilter: ['data-sender-names'] });
        });
        if (result === 'fail') throw new Error('Names temporarily unavailable');
        return [
          { senderId: 'ou_name_only', name: '临时候选', seenAt: 3 },
          { senderId: 'ou_recent', name: '小李', seenAt: 2 },
        ];
      }
      return [
        { senderId: 'ou_recent', name: '小李', seenAt: 2 },
        { senderId: 'ou_unknown', seenAt: 1 },
      ];
    }
    case 'connections.save': {
      mutations.push('save');
      root.dataset.rpcMutations = mutations.join(',');
      const command = saveRpc.input.parse(input);
      const item = connection.parse(command.connection),
        prior = rows.get(item.id);
      if (command.expectedRevision !== (prior?.revision ?? null)) throw new Error('连接已更新');
      const saved: PublicConnection = {
        ...item,
        ...(item.channel === 'feishu' && !prior && { feishuPrivateAccess: 'platform' as const }),
        revision: String(++revision),
        owner: prior?.owner ?? null,
        hasCredentials: !!command.credentials || !!prior?.hasCredentials,
        status: item.enabled ? 'online' : 'disabled',
      };
      rows.set(item.id, saved);
      return { connection: saved };
    }
    case 'connections.pair': {
      mutations.push('pair');
      root.dataset.rpcMutations = mutations.join(',');
      const { id } = pairRpc.input.parse(input);
      const bot = rows.get(id);
      if (!bot?.enabled || !bot.hasCredentials) throw new Error('连接不可配对');
      if (rejectNextPair) {
        rejectNextPair = false;
        throw new Error('模拟配对失败');
      }
      if (root.dataset.pairPaused === 'true') await new Promise<void>((resolve) => {
        const observer = new MutationObserver(() => {
          if (root.dataset.pairPaused === 'true') return;
          observer.disconnect();
          resolve();
        });
        observer.observe(root, { attributes: true, attributeFilter: ['data-pair-paused'] });
      });
      return { code: '12345678', expiresAt: Date.now() + 60_000 };
    }
    case 'connections.remove': {
      const command = removeRpc.input.parse(input);
      rows.delete(command.id);
      return {};
    }
    default:
      throw new Error('Unknown method');
  }
}
const settingsScreens = new Map<string, Parameters<PluginClientContext['addSettingsScreen']>[0]>();
const workspacePanels = new Map<string, Parameters<PluginClientContext['addWorkspacePanel']>[0]>();
const host: Pick<PluginClientContext, 'addSettingsScreen' | 'addWorkspacePanel'> = {
  addSettingsScreen(screen) {
    settingsScreens.set(screen.id, screen);
    return () => { settingsScreens.delete(screen.id); };
  },
  addWorkspacePanel(panel) {
    workspacePanels.set(panel.id, panel);
    return () => { workspacePanels.delete(panel.id); };
  },
};
contribute(host as PluginClientContext);

function renderSurface() {
  if (root.dataset.surface !== 'workspace') {
    const settings = settingsScreens.get('settings');
    if (!settings) throw new Error('The Paseo Channels settings screen is unavailable');
    return <settings.Component {...surface} />;
  }
  const panel = workspacePanels.get('channels');
  if (!panel || panel.context === 'agent' || !panel.locations?.includes('workspace') || !panel.locations.includes('explorer')) {
    throw new Error('The Paseo Channels panel must be available in the workspace and Explorer');
  }
  const props: PluginWorkspacePanelProps = {
    ...surface,
    context: 'workspace',
    workspaceId: 'w',
    revision: 0,
    params: {},
    tab: {
      id: 'channels-tab',
      setModified(modified) { root.dataset.modified = String(modified); },
      state: undefined,
      setState() { throw new Error('Connection drafts must not be written to restored tab state'); },
    },
  };
  return <panel.Component {...props} />;
}

createRoot(root).render(
  <PluginRpcProvider
    invoke={invoke}
    subscribe={(method, input, observer) => {
      if (method === botCreation.name) {
        const controller = new AbortController();
        const { signal } = controller;
        const release = () => {
          controller.abort();
          // Simulate an event already in transit when the client released this subscription.
          root.addEventListener('late-result', () => {
            observer.event({ kind: 'credentials', appId: 'cli_stale', appSecret: 'stale' });
            observer.closed();
          }, { once: true });
        };
        void createBot(botCreation.input.parse(input), {
          signal, push: async event => observer.event(event),
        }, async options => {
          root.dataset.preset = options.appPreset?.name;
          options.onQRCodeReady({ url: 'https://accounts.feishu.cn/test', expireIn: 60 });
          await new Promise<void>((resolve, reject) => {
            root.addEventListener('authorize', () => resolve(), { signal });
            root.addEventListener('expired_token', () => reject({ code: 'expired_token' }), { signal });
            root.addEventListener('poll-failed', () => reject(new Error('synthetic')), { signal });
            signal.addEventListener('abort', () => resolve());
          });
          return { client_id: 'cli_new', client_secret: 'synthetic' };
        }).catch(error => observer.closed(error));
        return Object.assign(release, { ready: Promise.resolve(), release: async () => release() });
      }
      throw new Error('unused');
    }}
  >
    <PluginTranslationProvider runtime={translations}>
      {renderSurface()}
    </PluginTranslationProvider>
  </PluginRpcProvider>,
);
