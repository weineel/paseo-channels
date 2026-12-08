import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Channel, Credentials, Incoming } from '../../shared/channel.ts';
import { Store } from '../../server/store.ts';

// Pass each platform's actual normalized event across the persistent admission boundary.
export function verifyGroupRouting(channel: Channel, credentials: Credentials, incoming: Incoming) {
  const dir = mkdtempSync(join(tmpdir(), 'paseo-channel-admission-'));
  const db = new Store(dir);
  try {
    db.save(
      {
        id: 'robot',
        channel,
        name: 'Test robot',
        enabled: true,
        dmOverrides: [],
        route: { kind: 'agent', agentId: 'default', share: false },
        groups: [
          {
            chatId: incoming.chatId,
            members: [incoming.senderId],
            separateThreads: false,
            route: { kind: 'agent', agentId: 'group-target', share: false },
          },
        ],
      },
      credentials,
    );
    const code = db.pair('robot').code;
    assert.equal(
      db.accept('robot', {
        id: 'pair',
        chatId: 'private',
        senderId: 'owner',
        kind: 'dm',
        mentioned: false,
        text: code,
      }),
      'paired',
    );
    db.accept('robot', { ...incoming, senderId: 'someone-else' });
    assert.equal(db.pending().length, 0);
    assert.equal(db.accept('robot', incoming), 'queued');
    db.accept('robot', incoming);
    const jobs = db.pending();
    assert.equal(jobs.length, 1);
    assert.deepEqual(jobs[0].route, { kind: 'agent', agentId: 'group-target', share: false });
    assert.equal(jobs[0].message.id, incoming.id);
    assert.equal(jobs[0].message.threadId, incoming.threadId);
    assert.deepEqual(jobs[0].message.replyData, incoming.replyData);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
