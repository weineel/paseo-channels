/** Map acceptance slots to the existing connections for their staged applications. */
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

const filenames = ['feishu-test.json', 'feishu-test-2.json'];
type Slot = { slot: string; id: string; credentials?: { appId: string; appSecret: string } };

export async function resolveFeishuSlots(
  directory: string,
  db: DatabaseSync,
  mode: 'read' | 'select' | 'import',
): Promise<Slot[]> {
  const findByAppId = db.prepare(
    "SELECT id FROM bots WHERE json_extract(spec,'$.channel')='feishu' AND trim(json_extract(credentials,'$.appId'))=?",
  );
  const exists = db.prepare('SELECT 1 FROM bots WHERE id=?');
  const fallback = filenames.map((_, index) => {
    const slot = 'feishu-test-' + (index + 1);
    return { slot, id: slot };
  });
  async function readStaged(filename: string) {
    const path = join(directory, filename);
    const info = await lstat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (!info) return;
    if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error('测试文件权限不符');
    const saved = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    const appId = typeof saved.appId === 'string' && saved.appId.trim();
    const appSecret = typeof saved.appSecret === 'string' && saved.appSecret.trim();
    if (!appId || !appSecret) throw new Error('测试配置不完整');
    return { appId, appSecret };
  }
  const slots = await Promise.all(
    filenames.map(async (filename, index) => {
      const { slot } = fallback[index];
      const credentials = await readStaged(filename).catch((error) => {
        if (mode !== 'read') throw error;
      });
      if (!credentials) return { ...fallback[index], appId: undefined };
      const { appId } = credentials;
      const existingId = findByAppId.get(appId)?.id;
      let id = typeof existingId === 'string' ? existingId : slot;
      if (!existingId && exists.get(slot)) {
        const suffix = createHash('sha256').update(appId).digest('hex').slice(0, 12);
        id = slot + '-' + suffix;
        if (exists.get(id)) throw new Error('测试连接 ID 已被不同的应用使用');
      }
      return { slot, id, appId, credentials: mode === 'import' ? credentials : undefined };
    }),
  );
  if (
    new Set(slots.map((entry) => entry.id)).size !== slots.length ||
    (slots[0].appId && slots[0].appId === slots[1].appId)
  ) {
    if (mode === 'read') return fallback;
    throw new Error('两个验收位置使用了同一个飞书应用');
  }
  return slots.map(({ slot, id, credentials }) => ({ slot, id, credentials }));
}
