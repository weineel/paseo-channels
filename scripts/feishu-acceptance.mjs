/** Import locally staged bots into the selected acceptance daemon using its plugin RPC. */
import { readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createPaseoApi } from '@getpaseo/client';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHostClient } from '@getpaseo/client/node';
import { resolveFeishuSlots } from './feishu-test-slots.ts';
import { PLUGIN_ID } from '../shared/identity.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const staging = resolve(root, '.local');
const home = join(staging, 'acceptance-home');
const database = join(home, 'plugin-data', PLUGIN_ID, 'channel.sqlite');
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const testMarkers = [
  'CHANNEL-DM-42',
  'CHANNEL-BOT-A',
  'CHANNEL-BOT-B',
  'CHANNEL-TOPIC-A',
  'CHANNEL-TOPIC-B',
];
const hash = (value) => createHash('sha256').update(value).digest('hex');
const tag = (value) => (value ? hash(value).slice(0, 12) : null);
async function reportDeliveries(api, list, labels) {
  const ids = [...labels.keys()];
  const db = new DatabaseSync(database, {
    readOnly: true,
  });
  const host = createPaseoApi(api);
  try {
    const agents = new Map();
    for (const row of db
      .prepare('SELECT target FROM bindings WHERE bot IN (?,?) AND target IS NOT NULL')
      .all(...ids)) {
      const { agentId } = JSON.parse(row.target);
      agents.set(tag(agentId), agentId);
    }
    for (const bot of list.filter((bot) => labels.has(bot.id) && bot.route?.kind === 'agent')) {
      agents.set(tag(bot.route.agentId), bot.route.agentId);
    }
    const rows = db
      .prepare(
        'SELECT j.bot,j.receipt,d.summary FROM deliveries d JOIN jobs j ON d.seq=j.seq WHERE j.bot IN (?,?) ORDER BY d.seq',
      )
      .all(...ids);
    if (!rows.length) console.log('两台测试机器人尚无已完成的业务回执。');
    for (const row of rows) {
      const item = JSON.parse(row.summary);
      const expected = item.replyTo;
      const key = 'channel-' + hash(JSON.stringify([row.bot, row.receipt]));
      const agentId = agents.get(item.agent);
      let timeline = '未核对',
        inputMarkers = null,
        markers = null;
      if (agentId && item.turnId) {
        const page = await host.agents.ref(agentId).timeline.refetch({
          direction: 'tail',
          limit: 150,
          projection: 'canonical',
          wholeTurns: true,
        });
        const turn = page.entries.filter((entry) => entry.turnId === item.turnId);
        const inputs = turn.filter((entry) => entry.item.type === 'user_message');
        if (!page.error && inputs.length === 1 && inputs[0].item.clientMessageId === key) {
          const answer =
            turn.findLast((entry) => entry.item.type === 'assistant_message')?.item.text ?? '';
          timeline = answer ? '已核对同一回合的输入和答复' : '已核对输入';
          // Print only pre-agreed test markers. Conversation contents stay in Paseo.
          inputMarkers = testMarkers.filter((marker) => inputs[0].item.text?.includes(marker));
          if (answer) markers = testMarkers.filter((marker) => answer.includes(marker));
        }
      }
      const receipts = {};
      for (const [stage, receipt] of Object.entries(item.receipts ?? {})) {
        receipts[stage] = {
          message: tag(receipt.messageId),
          sameChat: expected?.chatId && receipt.chatId ? expected.chatId === receipt.chatId : null,
          sameThread:
            expected?.threadId && receipt.threadId ? expected.threadId === receipt.threadId : null,
          parentMatches:
            expected?.messageId && receipt.parentId ? expected.messageId === receipt.parentId : null,
        };
      }
      console.log(
        JSON.stringify({
          slot: labels.get(row.bot),
          kind: item.kind,
          outcome: item.outcome,
          failed: item.failed,
          sourceMessage: tag(expected?.messageId),
          chat: tag(expected?.chatId),
          thread: tag(expected?.threadId),
          agent: item.agent,
          workspace: item.workspace,
          turn: tag(item.turnId),
          startedAt: item.startedAt,
          answeredAt: item.answeredAt,
          timeline,
          inputMarkers,
          markers,
          reaction: item.reaction && {
            emoji: item.reaction.emoji,
            receipt: tag(item.reaction.id),
          },
          completionReaction: item.completionReaction && {
            receipt: tag(item.completionReaction.id),
          },
          receipts,
        }),
      );
    }
  } finally {
    db.close();
    await host.dispose();
  }
}
async function main() {
  const { listen, serverId } = JSON.parse(await readFile(join(home, 'paseo.pid'), 'utf8'));
  if (!/^127\.0\.0\.1:\d+$/.test(listen)) throw new Error('验收 daemon 未监听本机回环地址');
  const api = createHostClient(listen, {
    clientId: 'channel-acceptance',
    clientType: 'cli',
    appVersion: '0.19.3',
    logger: silent,
    localCredential: async () => {
      const current = JSON.parse(await readFile(join(home, 'paseo.pid'), 'utf8'));
      if (current.listen !== listen || current.serverId !== serverId) throw new Error('daemon 已更换');
      return (await readFile(join(home, 'local-credential'), 'utf8')).trim();
    },
  });
  const call = (name, input) => api.invokePluginRpc(PLUGIN_ID, name, input);
  try {
    await api.connect();
    let list = await call('connections.list', {});
    const command = process.argv[2] ?? 'status';
    if (command === 'cold-probe-before') {
      const id = 'disabled-restart-probe';
      const spec = {
        id,
        name: '停用连接重启探针',
        channel: 'feishu',
        enabled: false,
        groups: [],
        dmOverrides: [],
      };
      await call('connections.save', {
        connection: spec,
        expectedRevision: list.find((c) => c.id === id)?.revision ?? null,
      });
      return;
    }
    if (command === 'probe') {
      const fake = {
        id: 'credential-probe',
        channel: 'feishu',
        name: '凭据脱敏自检',
        enabled: false,
        groups: [],
        dmOverrides: [],
      };
      const marker = 'SYNTHETIC_ONLY_redaction_probe';
      const before = list.find((c) => c.id === fake.id);
      await call('connections.save', {
        connection: fake,
        expectedRevision: before?.revision ?? null,
        credentials: { appId: 'cli_dummy', appSecret: marker },
      });
      list = await call('connections.list', {});
      if (JSON.stringify(list).includes(marker)) throw new Error('回读泄露');
      await call('connections.remove', {
        id: fake.id,
        expectedRevision: list.find((c) => c.id === fake.id).revision,
      });
      if ((await readFile(join(home, 'daemon.log'), 'utf8')).includes(marker))
        throw new Error('日志泄露');
      console.log('脱敏检查通过');
      return;
    }
    const db = new DatabaseSync(database, { readOnly: true });
    let slots;
    try {
      slots = await resolveFeishuSlots(
        staging,
        db,
        command === 'import' ? 'import' : ['prepare', 'pair'].includes(command) ? 'select' : 'read',
      );
    } finally {
      db.close();
    }
    const labels = new Map(slots.map(({ id, slot }) => [id, slot]));
    if (command === 'report') {
      await reportDeliveries(api, list, labels);
      return;
    }
    if (command === 'cold-probe-after') {
      const saved = list.find((c) => c.id === 'disabled-restart-probe');
      if (saved?.status !== 'disabled') throw new Error('停用状态未恢复');
      const active = list.filter((c) => labels.has(c.id));
      if (active.length !== 2 || active.some((c) => c.status !== 'online'))
        throw new Error('长连接尚未就绪');
      await call('connections.remove', { id: saved.id, expectedRevision: saved.revision });
      console.log('冷启动后两条长连接均已在线，停用连接仍停用');
      return;
    }
    if (command === 'prepare') {
      const host = createPaseoApi(api);
      try {
        const cwd = join(
          tmpdir(),
          'paseo-channel-' + createHash('sha256').update(serverId).digest('hex').slice(0, 16),
        );
        await mkdir(cwd, { recursive: true, mode: 0o700 });
        const workspace = await host.workspaces.open(cwd);
        const { models } = await host.providers.listModels('codex', { cwd });
        const model = models?.find((m) => m.isDefault) ?? models?.find((m) => m.isSelectable !== false);
        if (!model) throw new Error('无可用模型');
        for (const c of list.filter((c) => labels.has(c.id) && !c.route)) {
          const agent = await workspace.agents.create({
            config: { provider: 'codex/' + model.id },
            title: c.name + ' · 私聊验收',
            idempotencyKey: c.id + '-acceptance',
          });
          await call('connections.save', {
            expectedRevision: c.revision,
            connection: { ...c, route: { kind: 'agent', agentId: agent.id, share: false } },
          });
        }
        console.log('验收专用工作区与已有聊天就绪');
      } finally {
        await host.dispose();
      }
      return;
    }
    if (command === 'pair') {
      if (!process.stdout.isTTY) throw new Error('配对码仅在用户本机终端显示');
      for (const c of list.filter((c) => labels.has(c.id) && !c.owner)) {
        const { code } = await call('connections.pair', { id: c.id });
        console.log(c.name + '：私聊该机器人发送 ' + code + '（5 分钟内有效）');
      }
      return;
    }
    if (command === 'import') {
      for (const [index, { id, credentials }] of slots.entries()) {
        if (!credentials) {
          console.log('机器人 ' + (index + 1) + ' 待本地录入');
          continue;
        }
        const prior = list.find((c) => c.id === id);
        await call('connections.save', {
          connection: prior ?? {
            id,
            channel: 'feishu',
            name: '飞书测试 ' + (index + 1),
            enabled: true,
            groups: [],
            dmOverrides: [],
          },
          expectedRevision: prior?.revision ?? null,
          credentials,
        });
      }
      list = await call('connections.list', {});
    }
    for (const { slot, id } of slots) {
      const c = list.find((connection) => connection.id === id);
      if (!c) {
        console.log(slot, '待配置');
        continue;
      }
      console.log(
        slot,
        c.status,
        c.owner ? '已配对' : '待配对',
        c.hasCredentials ? '凭据已保存' : '待配置',
        '已授权群数',
        c.groups.length,
      );
    }
  } finally {
    await api.close();
  }
}
main().catch(() => {
  console.error('验收连接操作失败，请核对本地 daemon、插件启动状态和凭据文件权限。');
  process.exitCode = 1;
});
