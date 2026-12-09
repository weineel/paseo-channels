import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath, URL } from 'node:url';
import { dataDirectory } from '../server/data.ts';
import { LEGACY_PLUGIN_ID, PLUGIN_ID } from '../shared/identity.ts';

type Plugin = {
  id: string;
  path?: string;
  source?: string;
  enabled: boolean;
  status: string;
  installation?: { identity: { kind: string; remote?: string; path?: string; pluginPath?: string } };
};

function isOurLegacyInstallation(plugin: Plugin, checkout: string) {
  try {
    const identity = plugin.installation?.identity;
    if (identity?.kind === 'directory') {
      return !!identity.path && realpathSync(identity.path) === checkout;
    }
    if (!identity) {
      return plugin.source === 'directory' && !!plugin.path && realpathSync(plugin.path) === checkout;
    }
    if (
      identity.kind !== 'git' ||
      !identity.remote?.startsWith('file:') ||
      (identity.pluginPath !== undefined && identity.pluginPath !== '.')
    ) return false;
    const source = realpathSync(fileURLToPath(identity.remote));
    return source === checkout || source === realpathSync(join(checkout, '.git'));
  } catch {
    return false;
  }
}

export async function migrateChannelData(home: string, checkout: string, plugins: Plugin[]) {
  const legacy = plugins.find(({ id }) => id === LEGACY_PLUGIN_ID);
  if (!legacy || !isOurLegacyInstallation(legacy, realpathSync(checkout))) {
    throw new Error('无法确认旧插件来自当前项目目录，未读取旧数据库。');
  }
  if (legacy.enabled !== false || legacy.status !== 'disabled') {
    throw new Error(`请先停用已确认来源的 ${LEGACY_PLUGIN_ID}，并保持停用直至迁移完成。`);
  }
  if (plugins.some(({ id }) => id === PLUGIN_ID)) {
    throw new Error(`请在安装 ${PLUGIN_ID} 之前迁移，避免覆盖现有配置。`);
  }

  const root = realpathSync(home);
  const dataRoot = join(root, 'plugin-data');
  const legacyDirectory = join(dataRoot, LEGACY_PLUGIN_ID);
  const legacyDatabase = join(legacyDirectory, 'channel.sqlite');
  if (
    !lstatSync(dataRoot).isDirectory() ||
    !lstatSync(legacyDirectory).isDirectory() ||
    !lstatSync(legacyDatabase).isFile()
  ) {
    throw new Error('旧数据目录和数据库必须位于 daemon home 内的普通文件路径。');
  }

  const destination = dataDirectory(root);
  mkdirSync(destination, { recursive: true, mode: 0o700 });
  if (!lstatSync(destination).isDirectory()) {
    throw new Error('目标数据目录不可用。');
  }
  const database = join(destination, 'channel.sqlite');
  if (['', '-wal', '-shm', '-journal'].some((suffix) => existsSync(database + suffix))) {
    throw new Error('目标数据库或其附属文件已存在。请保留该文件并核对当前安装。');
  }

  const source = new DatabaseSync(legacyDatabase, { readOnly: true });
  try {
    // Verify this project's legacy schema without reading credential or message values.
    source.prepare('SELECT id, revision, spec, owner, credentials, pair_hash, expires FROM bots LIMIT 0');
    source.prepare('SELECT bot, channel, remote FROM identities LIMIT 0');
    source.prepare('SELECT bot, scope, destination, key, target, shared FROM bindings LIMIT 0');
    source.prepare('SELECT seq, bot, receipt, data FROM jobs LIMIT 0');
    source.prepare('SELECT seq, summary FROM deliveries LIMIT 0');

    const temporaryDirectory = mkdtempSync(join(destination, '.migration-'));
    try {
      const snapshot = join(temporaryDirectory, 'channel.sqlite');
      await backup(source, snapshot);
      chmodSync(destination, 0o700);
      chmodSync(snapshot, 0o600);
      // Publish the complete snapshot atomically and refuse to replace a database created meanwhile.
      linkSync(snapshot, database);
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  } finally {
    source.close();
  }
}

if (import.meta.main) {
  try {
    const [flag, home, ...rest] = process.argv.slice(2);
    if (flag !== '--home' || !home || rest.length) {
      throw new Error('用法：node scripts/migrate-paseo-channels.ts --home <Paseo daemon home>');
    }
    let plugins: Plugin[];
    try {
      plugins = JSON.parse(
        execFileSync('paseo', ['plugin', 'ls', '--home', home, '--json'], { encoding: 'utf8' }),
      );
      if (!Array.isArray(plugins)) throw new Error('无法读取插件列表。');
    } catch {
      throw new Error('无法读取指定 daemon 的插件列表，请确认 daemon 已启动。');
    }
    await migrateChannelData(home, fileURLToPath(new URL('../', import.meta.url)), plugins);
    console.log(`已复制旧数据库。请保持 ${LEGACY_PLUGIN_ID} 停用，再安装 ${PLUGIN_ID}。`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : '迁移失败。');
    process.exitCode = 1;
  }
}
