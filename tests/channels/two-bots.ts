import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { Bridge } from '../../server/bridge.ts';
import { Store } from '../../server/store.ts';
import type { Channel, ChannelAdapter, Credentials } from '../../shared/channel.ts';

export const bots = ['A', 'B'] as const;
export type Bot = (typeof bots)[number];

// Only the agent execution and platform endpoints are replaced. All ingress,
// routing, binding, deduplication and reply dispatch use the production paths.
export async function startTwoBots(
  t: TestContext,
  channel: Channel,
  adapter: ChannelAdapter,
  credentials: Record<Bot, Credentials>,
  chatId: string,
  memberId: string,
) {
  const dir = mkdtempSync(join(tmpdir(), 'channel-two-bots-'));
  const store = new Store(dir);
  const runs: string[] = [];
  const bridge = new Bridge(
    store,
    {
      async resolve(route) {
        if (route.kind !== 'agent') throw new Error('Expected group agent');
        return { workspaceId: 'workspace', agentId: route.agentId };
      },
      async run(agent, _id, text) {
        const result = agent + '/' + text.trim().split(/\s+/).at(-1);
        runs.push(result);
        return { text: result };
      },
    },
    { discord: adapter, telegram: adapter, dingtalk: adapter, feishu: adapter },
  );
  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (const bot of bots) {
    store.save(
      {
        id: bot,
        name: bot,
        channel,
        enabled: true,
        dmOverrides: [],
        groups: [
          {
            chatId,
            members: [memberId],
            separateThreads: false,
            route: { kind: 'agent', agentId: 'agent-' + bot, share: false },
          },
        ],
      },
      credentials[bot],
    );
    assert.equal(
      store.accept(bot, {
        kind: 'dm',
        senderId: 'owner-' + bot,
        chatId: 'private-' + bot,
        id: 'pair',
        mentioned: false,
        text: store.pair(bot).code,
      }),
      'paired',
    );
  }
  await bridge.start();
  return {
    async restart() {
      await bridge.stop();
      await bridge.start();
    },
    async verify() {
      await t.waitFor(
        () => {
          assert.deepEqual([...runs].sort(), [
            'agent-A/both',
            'agent-A/first',
            'agent-B/both',
            'agent-B/second',
          ]);
          assert.equal(store.pending().length, 0);
        },
        { interval: 10, timeout: 3000 },
      );
    },
  };
}
