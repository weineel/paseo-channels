import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';
import { chromium, expect } from '@playwright/test';

test('settings saves credentials write-only, validates provider options and routes topic replies per group', async () => {
  const controls = fileURLToPath(new URL('./settings-ui/host-controls.tsx', import.meta.url));
  const client = fileURLToPath(
    new URL('../node_modules/@getpaseo/plugin/dist/client/rpc-context.js', import.meta.url),
  );
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('./settings-ui/fixture.tsx', import.meta.url))],
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'test-host',
        setup(build) {
          build.onResolve({ filter: /^@getpaseo\/plugin\/client\/ui$/ }, () => ({ path: controls }));
          build.onResolve({ filter: /^@getpaseo\/plugin\/client$/ }, () => ({ path: client }));
        },
      },
    ],
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: outputFiles[0].text });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    await button('新建连接').click();
    await field('连接名称').fill('飞书测试');
    await field('App ID').fill('test_id');
    await expect(field('App Secret')).toHaveAttribute('type', 'password');
    await field('App Secret').fill('SYNTHETIC');
    await field('消息去向').selectOption('project');
    await field('项目').selectOption('p');
    await field('创建独立 Git worktree').check();
    await field('基准分支').selectOption('main');
    await field('Provider').selectOption('codex');
    await field('模型').selectOption('m');
    await button('保存连接').click();
    await expect(page.getByText('请选择该模型支持的思考强度')).toBeVisible();
    await field('思考强度').selectOption('high');
    await field('运行模式').selectOption('ro');
    await button('保存连接').click();
    await button('编辑').click();
    await expect(field('App Secret')).toHaveValue('');
    await expect(field('基准分支')).toHaveValue('main');
    await expect(field('思考强度')).toHaveValue('high');
    await button('生成配对码').click();
    await expect(page.getByText('12345678', { exact: false })).toBeVisible();
    await button('添加群').click();
    await field('选择最近的群').selectOption('oc_test');
    await field('从近期发送者中添加').selectOption('ou_test');
    await page.getByLabel('每个话题独立会话').check();
    await button('应用规则').click();
    await button('保存连接').click();
    await button('编辑').click();
    const group = page.getByRole('region', { name: '已启用的群' });
    await group.getByRole('button', { name: '编辑' }).click();
    await expect(field('群 ID')).toHaveValue('oc_test');
    await expect(field('允许调用的成员 ID')).toHaveValue('ou_test');
    await expect(field('每个话题独立会话')).toBeChecked();
    const editGroup = page.getByRole('region', { name: '编辑群规则' });
    await editGroup.getByLabel('消息去向').selectOption('agent');
    await editGroup.getByLabel('Paseo 聊天').selectOption('a');
    await expect(editGroup.getByText('研发 Codex / O4')).toBeVisible();
    await expect(editGroup.getByLabel('每个话题独立会话')).toHaveCount(0);
    await editGroup.getByLabel('允许多个 IM 会话共享').check();
    await button('应用规则').click();
    await field('消息去向').selectOption('workspace');
    await field('工作区').selectOption('w');
    await field('创建 agent 的方式').selectOption('profile');
    await field('Agent profile').selectOption('qa');
    await expect(page.getByText('测试助手 Codex / Quick / Default')).toBeVisible();
    await field('启用连接').uncheck();
    await button('保存连接').click();
    await expect(page.getByText('飞书 · 已停用', { exact: false })).toBeVisible();
    await button('编辑').click();
    await button('移除').click();
    await button('确认移除').click();
    await expect(button('新建连接')).toBeVisible();
    await expect(button('编辑')).toHaveCount(0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
