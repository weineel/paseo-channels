import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Store } from '../server/store.ts';
import { feishuReply } from '../server/channels/feishu.ts';
import type { Incoming } from '../shared/channel.ts';
import type { Connection, Route } from '../shared/model.ts';

test('飞书不同话题默认共用群历史，隔离只改变工作区和项目去向的绑定', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'paseo-feishu-topic-routing-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const workspace: Route = {
    kind: 'workspace',
    workspaceId: 'workspace',
    launch: { kind: 'provider', provider: 'codex', model: 'test' },
  };
  const config: Connection = {
    id: 'connection',
    name: '验收',
    channel: 'feishu',
    enabled: true,
    dmOverrides: [],
    groups: [{ chatId: 'group', members: ['member'], separateThreads: false, route: workspace }],
  };
  store.save(config, { appId: 'fixture', appSecret: 'test-only' });
  store.accept(config.id, {
    id: 'pair',
    chatId: 'private',
    senderId: 'owner',
    kind: 'dm',
    mentioned: false,
    text: store.pair(config.id).code,
  });
  const groupMessage: Incoming = {
    id: '',
    chatId: 'group',
    senderId: 'member',
    kind: 'group',
    mentioned: true,
    text: 'test',
  };

  function groupBindings(batch: string) {
    const first = { ...groupMessage, id: batch + '-first', threadId: 'first' };
    const second = { ...groupMessage, id: batch + '-second', threadId: 'second' };
    const main = { ...groupMessage, id: batch + '-main' };
    for (const message of [first, second, main]) {
      assert.equal(store.accept(config.id, message), 'queued');
    }
    const jobs = store.pending();
    assert.deepEqual(
      jobs.map((job) => job.message.threadId),
      ['first', 'second', undefined],
    );
    const keys = jobs.map((job) => {
      const reply = feishuReply(job.message, 'test answer', 'batch', 0);
      assert.equal(reply.path.message_id, job.message.id);
      assert.equal(reply.data.reply_in_thread, job.message.threadId ? true : undefined);
      const { key } = store.binding(job);
      store.finish(job);
      return key;
    });
    return keys;
  }

  const allShared = groupBindings('default');
  assert.equal(new Set(allShared).size, 1);
  store.save({ ...config, groups: [{ ...config.groups[0], separateThreads: true }] });
  const separated = groupBindings('separated');
  assert.equal(new Set(separated).size, 3);
  assert.equal(separated[2], allShared[2]);

  const project: Route = { kind: 'project', projectId: 'project', launch: workspace.launch };
  store.save({
    ...config,
    groups: [{ ...config.groups[0], route: project, separateThreads: true }],
  });
  const separatedProject = groupBindings('project');
  assert.equal(new Set(separatedProject).size, 3);

  const existing: Route = { kind: 'agent', agentId: 'chosen', share: false };
  store.save({
    ...config,
    groups: [{ ...config.groups[0], route: existing, separateThreads: true }],
  });
  const sharedExistingChat = groupBindings('existing');
  assert.equal(new Set(sharedExistingChat).size, 1);
});
