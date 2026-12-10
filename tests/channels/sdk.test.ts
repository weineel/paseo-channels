import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSdk } from '../../server/channels/sdk.ts';
import { LEGACY_PLUGIN_ID, PLUGIN_ID } from '../../shared/identity.ts';

test('a daemon worker outside the checkout resolves transport SDKs from its registered plugin directory', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'paseo-channel-sdk-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'installed plugin');
  const dependency = join(dir, 'node_modules', 'protocol-fixture');
  const legacy = join(home, 'another plugin');
  const otherDependency = join(legacy, 'node_modules', 'protocol-fixture');
  mkdirSync(dependency, { recursive: true });
  mkdirSync(otherDependency, { recursive: true });
  writeFileSync(join(dependency, 'index.js'), 'module.exports = { fromInstalledDirectory: true };');
  writeFileSync(join(otherDependency, 'index.js'), 'throw new Error("Unrelated plugin");');
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      plugins: {
        [LEGACY_PLUGIN_ID]: { source: 'directory', path: legacy },
        [PLUGIN_ID]: { source: 'directory', path: dir },
      },
    }),
  );
  assert.deepEqual(loadSdk('protocol-fixture', home), { fromInstalledDirectory: true });
});

test('Discord gateway binds the READY bot before messages, and a refused identity cannot admit traffic', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'paseo-channel-discord-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fakePackage = join(dir, 'plugin', 'node_modules', 'discord.js');
  mkdirSync(fakePackage, { recursive: true });
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ plugins: { [PLUGIN_ID]: { source: 'directory', path: join(dir, 'plugin') } } }),
  );
  // The SDK boundary reproduces the gateway's order of events (including a stray pre-READY frame).
  writeFileSync(
    join(fakePackage, 'index.js'),
    `
    const { EventEmitter } = require('node:events');
    class Client extends EventEmitter {
      channels={cache:new Map()};
      async login() {
        const message={t:'MESSAGE_CREATE',d:{id:'m',channel_id:'dm',author:{id:'user',username:'u'},mentions:[],content:'test'}};
        this.emit('raw',message);
        this.emit('raw',{t:'READY',d:{user:{id:'417'}}});
        this.emit('clientReady',{user:{id:'417',avatarURL:()=> 'https://cdn.discordapp.com/avatars/417/fixture.png'}});
        this.emit('raw',message);
        this.emit('reconnecting');
        this.emit('resume');
        this.emit('raw',message);
      }
      async destroy() {}
    }
    module.exports={Client,GatewayIntentBits:{Guilds:1,GuildMessages:512,DirectMessages:4096},
      Events:{Raw:'raw',ClientReady:'clientReady',ShardResume:'resume',ShardReconnecting:'reconnecting',Error:'error',ShardError:'shardError'}};
  `,
  );
  const adapter = new URL('../../server/channels/discord.ts', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import {discord} from ${JSON.stringify(adapter)};
    for (const accept of [true,false]) {
      const seen=[], states=[];
      const t=discord.create({token:'fixture'}, async msg=>{seen.push(msg.text)},state=>states.push(state),id=>{
        seen.push(id); if (!accept) throw new Error('wrong identity');
      });
      await t.start();
      assert.equal(await t.avatar(), accept ? 'https://cdn.discordapp.com/avatars/417/fixture.png' : undefined);
      await t.stop();
      assert.deepEqual(seen,accept?['417','test','test']:['417']);
      assert.deepEqual(states,accept?['connecting','online','connecting','online']:['connecting','error']);
    }
  `;
  execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
    env: { ...process.env, PASEO_HOME: dir },
    stdio: 'pipe',
  });
});

test('Feishu admits events across connections in callback order and refreshes avatars after reconnecting', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'paseo-channel-feishu-order-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const plugin = join(dir, 'plugin');
  const dep = join(plugin, 'node_modules', '@larksuiteoapi', 'node-sdk');
  mkdirSync(dep, { recursive: true });
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({ plugins: { [PLUGIN_ID]: { source: 'directory', path: plugin } } }),
  );
  writeFileSync(
    join(dep, 'index.js'),
    `
    const sockets = new Map(), reconnects = new Map(), replies = [],
      lookups = [], avatarLookups = [];
    class Client {
      im = { v1: { message: { reply: async request => {
        replies.push(request);
        return {code:0,data:{message_id:'sent-' + replies.length,parent_id:request.path.message_id,chat_id:'slow',thread_id:'thread'}};
      } } } };
      constructor({ appId }) {
        this.id = appId;
      }
      request({ url, signal, timeout }) {
        if (url.endsWith('/bot/v3/info')) {
          if (signal) return new Promise((resolve) => {
            const finish = (avatar, code = 0) => resolve({ code, bot: { open_id: this.id, avatar_url: avatar } });
            avatarLookups.push({ finish, signal, timeout });
          });
          return Promise.resolve({ code: 0, bot: {
            open_id: this.id,
            avatar_url: this.id === 'A' ? 'https://s1-imfile.feishucdn.com/static-resource/v1/fixture' : null,
          } });
        }
        return new Promise((resolve) =>
          lookups.push({ url, finish: (name) => resolve({ data: { name } }) }),
        );
      }
    }
    class EventDispatcher {
      register(events) {
        return events;
      }
    }
    class WSClient {
      constructor(opts) {
        this.opts = opts;
      }
      start({ eventDispatcher }) {
        sockets.set(this.opts.appId, eventDispatcher['im.message.receive_v1']);
        reconnects.set(this.opts.appId, () => {
          this.opts.onReconnecting();
          this.opts.onReconnected();
        });
        this.opts.onReady();
      }
      close() {}
    }
    module.exports = {
      Client,
      WSClient,
      EventDispatcher,
      LoggerLevel: { fatal: 0 },
      sockets,
      reconnects,
      avatarLookups,
      lookups,
      replies,
    };
  `,
  );
  const sdkModule = join(dep, 'index.js');
  const adapter = new URL('../../server/channels/feishu.ts', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { feishu } from ${JSON.stringify(adapter)};
    import sdk from ${JSON.stringify(sdkModule)};
    const seen = [];
    const connect = (id) =>
      feishu.create(
        { appId: id, appSecret: 'fixture' },
        async (msg) => {
          seen.push(msg);
        },
        () => {},
      );
    const a = connect('A'),
      b = connect('B');
    await Promise.all([a.start(), b.start()]);
    assert.equal(await a.avatar(), 'https://s1-imfile.feishucdn.com/static-resource/v1/fixture');
    assert.equal(await b.avatar(), null);
    assert.equal(sdk.avatarLookups.length, 0);
    const reconnect = sdk.reconnects.get('A');
    reconnect();
    const oldAvatar = a.avatar();
    assert.ok(sdk.avatarLookups[0].timeout > 0 && sdk.avatarLookups[0].timeout <= 5000);
    reconnect();
    assert.equal(sdk.avatarLookups[0].signal.aborted, true);
    const currentAvatar = a.avatar();
    const updated = 'https://s1-imfile.feishucdn.com/static-resource/v1/new';
    sdk.avatarLookups[1].finish(updated);
    assert.equal(await currentAvatar, updated);
    sdk.avatarLookups[0].finish('https://s1-imfile.feishucdn.com/static-resource/v1/old');
    assert.equal(await oldAvatar, undefined);
    reconnect();
    const failedAvatar = a.avatar();
    sdk.avatarLookups[2].finish(updated, 99991672);
    assert.equal(await failedAvatar, undefined);
    assert.equal(sdk.lookups.length, 0);
    function emit(bot, chat, id) {
      return sdk.sockets.get(bot)({
        app_id: bot,
        sender: { sender_type: 'user', sender_id: { open_id: 'user' } },
        message: {
          message_type: 'text',
          chat_type: 'group',
          chat_id: chat,
          message_id: id,
          content: '{"text":"@_user_1 hello"}',
          mentions: [{ key: '@_user_1', id: { open_id: bot }, name: 'bot' }],
        },
      });
    }
    const first = emit('A', 'slow', 'one');
    assert.deepEqual(
      seen.map((m) => m.id),
      ['one'],
    );
    const slow = a.chatName(seen[0]);
    const second = emit('B', 'fast', 'two');
    const third = emit('A', 'fast', 'three');
    assert.deepEqual(
      seen.map((m) => m.id),
      ['one', 'two', 'three'],
    );
    const fast = b.chatName(seen[1]);
    sdk.lookups.find((x) => x.url.endsWith('/fast')).finish('Fast');
    assert.equal(await fast, 'Fast');
    sdk.lookups.find((x) => x.url.endsWith('/slow')).finish('Slow');
    assert.equal(await slow, 'Slow');
    await Promise.all([first, second, third]);
    await emit('B', 'fast', 'four');
    assert.equal(seen.at(-1).chatName, 'Fast');
    assert.equal(sdk.lookups.length, 2);
    const receipts = [];
    const original = {...seen[0],threadId:'thread'};
    for (const stage of ['notice','answer','answer']) {
      await a.reply(original,'same text',{ sent:0,stage,confirm(){},receipt:r=>receipts.push(r) });
    }
    assert.notEqual(sdk.replies[0].data.uuid,sdk.replies[1].data.uuid);
    assert.equal(sdk.replies[1].data.uuid,sdk.replies[2].data.uuid);
    assert.deepEqual(receipts[1],{messageId:'sent-2',parentId:'one',chatId:'slow',threadId:'thread'});
    let authorized = true;
    await assert.rejects(a.reply(original,'x'.repeat(3600),{
      sent:0, stage:'answer', confirm(){authorized=false},
      assertCurrent(){if(!authorized) throw Error('revoked')},
    }));
    assert.equal(sdk.replies.length,4);
    await a.stop();
    await b.stop();
  `;
  execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
    env: { ...process.env, PASEO_HOME: dir },
    stdio: 'pipe',
  });
});
