import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSdk } from '../../server/channels/sdk.ts';

test('a daemon worker outside the checkout resolves transport SDKs from its registered plugin directory', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'paseo-channel-sdk-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'installed plugin');
  const dependency = join(dir, 'node_modules', 'protocol-fixture');
  mkdirSync(dependency, { recursive: true });
  writeFileSync(join(dependency, 'index.js'), 'module.exports = { fromInstalledDirectory: true };');
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ plugins: { 'paseo-channel': { source: 'directory', path: dir } } }),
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
    JSON.stringify({ plugins: { 'paseo-channel': { source: 'directory', path: join(dir, 'plugin') } } }),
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
        this.emit('clientReady',{user:{id:'417'}});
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
      const seen=[];
      const t=discord.create({token:'fixture'}, async msg=>{seen.push(msg.text)},()=>{},id=>{
        seen.push(id); if (!accept) throw new Error('wrong identity');
      });
      await t.start(); await t.stop();
      assert.deepEqual(seen,accept?['417','test']:['417']);
    }
  `;
  execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
    env: { ...process.env, PASEO_HOME: dir },
    stdio: 'pipe',
  });
});
