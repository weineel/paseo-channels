import assert from 'node:assert/strict';
import test from 'node:test';
import { PaseoHost } from '../server/paseo.ts';
import { ActionError } from '../server/errors.ts';

test('回复一个已完成的 IM 消息时只取该回合的最终答复', async () => {
  const page = {
    entries: [
      { turnId: 'first', item: { type: 'user_message', clientMessageId: 'im-1', text: 'test' } },
      { turnId: 'first', item: { type: 'assistant_message', text: '给 A 的结果' } },
      { turnId: 'second', item: { type: 'user_message', clientMessageId: 'im-2' } },
      { turnId: 'second', item: { type: 'assistant_message', text: '给 B 的结果' } },
    ],
    hasOlder: false,
    agent: { status: 'idle' },
  };
  const api = { agents: { ref: () => ({ timeline: { refetch: async () => page } }) } };
  const host = new PaseoHost({ api: api as never });
  assert.deepEqual(await host.run('agent', 'im-1', 'test', true), { text: '给 A 的结果' });
});

test('宿主合并外部消息时不把混合答复送给某个群', async () => {
  const page = {
    hasOlder: false,
    agent: { status: 'idle' },
    entries: [
      { turnId: 'turn', item: { type: 'user_message', clientMessageId: 'im-1', text: 'mixed source' } },
      { turnId: 'turn', item: { type: 'assistant_message', text: '来自两个群的内容' } },
    ],
  };
  const api = { agents: { ref: () => ({ timeline: { refetch: async () => page } }) } };
  await assert.rejects(
    new PaseoHost({ api: api as never }).run('agent', 'im-1', '请求 A', true),
    /归属|合并/,
  );
});

test('用户项先入时间线、稍后获得回合标识时等待最终归属', async () => {
  let reads = 0;
  let sends = 0;
  const api = {
    agents: {
      ref: () => ({
        send: async () => {
          sends++;
        },
        timeline: {
          refetch: async () => {
            reads++;
            const done = reads > 1;
            return {
              hasOlder: false,
              agent: { status: done ? 'idle' : 'running' },
              entries: [
                {
                  turnId: done ? 't' : undefined,
                  item: { type: 'user_message', clientMessageId: 'm', text: 'ping' },
                },
                ...(done ? [{ turnId: 't', item: { type: 'assistant_message', text: 'pong' } }] : []),
              ],
            };
          },
        },
      }),
    },
  };
  const host = new PaseoHost({ api: api as never });
  assert.deepEqual(await host.run('a', 'm', 'ping', true), { text: 'pong' });
  assert.equal(sends, 0);
});

test('归档绑定给出用户可见的重选去向提示，网络异常保持为可重试故障', async () => {
  const archived = {
    agents: { ref: () => ({ refresh: async () => ({ agent: { archivedAt: '2026-01-01' } }) }) },
  };
  const route = { kind: 'agent', agentId: 'a', share: false } as const;
  await assert.rejects(
    new PaseoHost({ api: archived as never }).resolve(route, '', 'k'),
    (error: unknown) => error instanceof ActionError && error.publicMessage.includes('重新选择'),
  );
  const disconnected = {
    agents: {
      ref: () => ({
        refresh: async () => {
          throw new Error('connection closed');
        },
      }),
    },
  };
  await assert.rejects(
    new PaseoHost({ api: disconnected as never }).resolve(route, '', 'k'),
    (error: unknown) => error instanceof Error && !(error instanceof ActionError),
  );
});

test('当前 IM 回合等待审批时给出 Paseo 提示，审批结束后继续原回合', async () => {
  let approved = false;
  const api = {
    agents: {
      ref: () => ({
        timeline: {
          refetch: async () => ({
            hasOlder: false,
            agent: approved
              ? { status: 'idle' }
              : {
                  status: 'running',
                  activeTurn: { turnId: 'owned' },
                  pendingPermissions: [{ id: 'p' }],
                },
            entries: [
              { turnId: 'owned', item: { type: 'user_message', clientMessageId: 'm', text: '继续' } },
              ...(approved
                ? [{ turnId: 'owned', item: { type: 'assistant_message', text: '完成' } }]
                : []),
            ],
          }),
        },
      }),
    },
  };
  const host = new PaseoHost({ api: api as never });
  assert.ok((await host.run('a', 'm', '继续', true)).permission);
  approved = true;
  assert.deepEqual(await host.run('a', 'm', '继续', true), { text: '完成' });
});
