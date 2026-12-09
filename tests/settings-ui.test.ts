import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';
import { chromium, expect, type Browser } from '@playwright/test';
import { PLUGIN_NAME } from '../shared/identity.ts';

async function openSettings(
  browser: Browser,
  fixture: 'empty' | 'legacy-feishu' | 'route-review' | 'connection-error' = 'empty',
  locale = 'zh-CN',
  { hostDetails = false } = {},
) {
  const controls = fileURLToPath(new URL('./settings-ui/host-controls.tsx', import.meta.url));
  const client = fileURLToPath(new URL('./settings-ui/client.ts', import.meta.url));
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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const plugin = `<div id="root" data-fixture="${fixture}" data-locale="${locale}"></div>`;
  await page.setContent(
    hostDetails
      ? `<style>body { margin: 0; }</style>
        <div data-testid="settings-detail-scroll-body" style="height: 100vh; overflow-y: auto">
          <div style="display: flex; flex-direction: column; gap: 12px; padding: 0 12px 12px">
            <div data-testid="plugin-page-name">${PLUGIN_NAME}</div>
            <div style="display: contents">${plugin}</div>
            <div>
              <section aria-label="插件详情">
                <h2>详情</h2>
                <dl><dt>来源</dt><dd>插件市场</dd></dl>
              </section>
            </div>
          </div>
        </div>`
      : plugin,
  );
  await page.addScriptTag({ content: outputFiles[0].text });
  return page;
}

test('settings show the failed connection stage and error code in the host language', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'connection-error', 'en');
    await expect(page.getByText(/Could not load the Feishu SDK.*MODULE_NOT_FOUND/)).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText(/Could not load the Feishu SDK.*MODULE_NOT_FOUND/);
    await page.locator('#root').evaluate((root) => root.setAttribute('data-locale', 'zh-CN'));
    await expect(page.getByRole('alert')).toHaveText(/无法加载飞书 SDK.*MODULE_NOT_FOUND/);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('settings use the host language and keep the draft when it changes', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'empty', 'en');
    await expect(page.getByRole('region', { name: 'Bot connections' })).toBeVisible();
    await page.getByRole('button', { name: 'New connection', exact: true }).click();
    await page.getByLabel('Connection name').fill('Engineering assistant');
    await expect(page.getByRole('option', { name: 'Feishu', exact: true })).toHaveCount(1);
    await expect(page.getByLabel('Acknowledgement reaction')).toHaveValue('Typing');
    await expect(page.getByLabel('Message destination', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Save connection', exact: true }).click();
    await expect(page.getByText('Enter App ID.', { exact: true })).toBeVisible();
    await page.locator('#root').evaluate((root) => root.setAttribute('data-locale', 'zh-CN'));
    await expect(page.getByLabel('连接名称')).toHaveValue('Engineering assistant');
    await expect(page.getByLabel('消息去向', { exact: true })).toBeVisible();
    await expect(page.getByText('请填写 App ID', { exact: true })).toBeVisible();
    await page.locator('#root').evaluate((root) => root.setAttribute('data-locale', 'fr-CA'));
    await expect(page.getByLabel('Connection name')).toHaveValue('Engineering assistant');
    await expect(page.getByText('Enter App ID.', { exact: true })).toBeVisible();
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('settings saves credentials write-only, validates provider options and routes topic replies per group', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'empty', 'zh-CN', { hostDetails: true });
    await page.setViewportSize({ width: 390, height: 400 });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    await button('新建连接').click();
    const generateCode = button('生成配对码');
    await expect(generateCode).toBeDisabled();
    await expect(page.getByText('启用并保存连接后即可生成配对码。')).toBeVisible();
    await expect(field('处理提示')).toHaveValue('reaction');
    await expect(field('回应表情')).toHaveValue('Typing');
    await expect(field('完成后添加 DONE 表情')).toBeChecked();
    await field('回应表情').selectOption('OK');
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
    await expect(generateCode).toBeDisabled();
    await field('思考强度').selectOption('high');
    await field('运行模式').selectOption('ro');
    await expect(generateCode).not.toBeInViewport();
    await button('保存连接').click();
    await expect(page.getByRole('heading', { name: '飞书测试', exact: true })).toBeVisible();
    await expect(generateCode).toBeEnabled();
    await expect(generateCode).toBeInViewport();
    await expect(field('App Secret')).toHaveValue('');
    await expect(field('回应表情')).toHaveValue('OK');
    await expect(field('基准分支')).toHaveValue('main');
    await expect(field('思考强度')).toHaveValue('high');
    await generateCode.click();
    await expect(page.getByText('12345678', { exact: false })).toBeVisible();
    await button('添加群').click();
    await field('选择最近的群').selectOption('oc_test');
    await field('从近期发送者中添加到白名单').selectOption('ou_test');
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
    await field('智能体配置文件').selectOption('qa');
    await expect(page.getByText('测试助手 Codex / Quick / Default')).toBeVisible();
    await field('启用连接').uncheck();
    await button('保存连接').click();
    await expect(page.getByText('飞书 · 已停用', { exact: false })).toBeVisible();
    await button('编辑').click();
    await button('移除').click();
    await button('确认移除').click();
    await expect(button('新建连接')).toBeVisible();
    await expect(button('编辑')).toHaveCount(0);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('connection editors keep host details above the pinned bottom actions', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'legacy-feishu', 'zh-CN', { hostDetails: true });
    const viewport = { width: 390, height: 300 };
    await page.setViewportSize(viewport);
    const actions = page.getByRole('region', { name: '连接操作' });
    const scrollBody = page.getByTestId('settings-detail-scroll-body');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const arrowIcon = page.locator('[data-host-icon="ArrowLeft"]');
    const headerBack = button('返回连接列表').filter({ has: arrowIcon });
    const connectionList = page.getByRole('region', { name: '机器人连接' });
    const details = page.getByRole('region', { name: '插件详情' });
    async function expectDetailsAboveActions() {
      await scrollBody.evaluate((body) => body.scrollTo({ top: body.scrollHeight, behavior: 'instant' }));
      await expect(details.getByText('来源')).toBeInViewport();
      await expect(actions).toBeInViewport({ ratio: 1 });
      const detailsAtEnd = await details.boundingBox();
      const barAtEnd = await actions.boundingBox();
      assert.ok(detailsAtEnd && barAtEnd);
      expect(barAtEnd.y).toBeGreaterThanOrEqual(detailsAtEnd.y + detailsAtEnd.height);
    }
    await expect(details.getByText('来源')).toBeVisible();
    await button('编辑').click();
    const title = page.getByRole('heading', { name: '已有的飞书机器人', exact: true });
    await expect(title).toBeVisible();
    await expect(details).toBeVisible();
    await expect(headerBack).toHaveText('');
    const titleBox = await title.boundingBox();
    const arrowBox = await headerBack.boundingBox();
    const iconBox = await arrowIcon.boundingBox();
    const sectionBox = await page.getByRole('region', { name: '已有的飞书机器人', exact: true }).boundingBox();
    assert.ok(titleBox && arrowBox && iconBox && sectionBox);
    expect(iconBox.x).toBeCloseTo(sectionBox.x, 0);
    expect(titleBox.x - (iconBox.x + iconBox.width)).toBeCloseTo(8, 0);
    expect(arrowBox.width).toBeGreaterThanOrEqual(32);
    expect(arrowBox.x + arrowBox.width).toBeLessThanOrEqual(titleBox.x);
    expect(arrowBox.y + arrowBox.height / 2).toBeCloseTo(titleBox.y + titleBox.height / 2, 0);
    await headerBack.click();
    await expect(connectionList).toBeVisible();
    await expect(details.getByText('来源')).toBeVisible();

    await button('编辑').click();
    await expect(actions.getByRole('button')).toHaveText(['移除', '返回连接列表', '保存连接']);
    await scrollBody.evaluate((body) => body.scrollTo({ top: 0, behavior: 'instant' }));

    const [first, second, last] = await actions.getByRole('button').evaluateAll((buttons) =>
      buttons.map((item) => {
        const { x, right, y, height } = item.getBoundingClientRect();
        return { x, right, centerY: y + height / 2 };
      }),
    );
    const bar = await actions.boundingBox();
    assert.ok(bar);
    expect(first.right).toBeLessThanOrEqual(second.x);
    expect(second.right).toBeLessThanOrEqual(last.x);
    expect(first.centerY).toBeCloseTo(second.centerY, 0);
    expect(second.centerY).toBeCloseTo(last.centerY, 0);
    expect(first.x - bar.x).toBeLessThan(24);
    expect(bar.x + bar.width - last.right).toBeLessThan(24);
    expect(second.x - first.right).toBeGreaterThan(last.x - second.right);
    expect(Math.abs(bar.y + bar.height - viewport.height)).toBeLessThan(16);

    const scrollTop = await scrollBody.evaluate((body) => {
      const scrollRange = body.scrollHeight - body.clientHeight;
      body.scrollTo({ top: scrollRange / 2, behavior: 'instant' });
      return body.scrollTop;
    });
    expect(scrollTop).toBeGreaterThan(0);
    const scrolledBar = await actions.boundingBox();
    assert.ok(scrolledBar);
    expect(scrolledBar.y).toBeCloseTo(bar.y, 0);
    await expect(actions.getByRole('button', { name: '保存连接' })).toBeInViewport();

    await expectDetailsAboveActions();

    await button('移除').click();
    await expect(actions.getByRole('button')).toHaveText(['取消移除', '确认移除']);
    await button('取消移除').click();
    await expect(button('移除')).toBeVisible();
    await button('移除').click();
    await button('确认移除').click();
    await expect(button('编辑')).toHaveCount(0);
    await expect(details.getByText('来源')).toBeVisible();

    await button('新建连接').click();
    await expect(actions.getByRole('button')).toHaveCount(2);
    await expect(button('移除')).toHaveCount(0);
    await expect(button('保存连接')).toBeInViewport();
    await expect(page.getByRole('heading', { name: '新建机器人连接' })).toBeVisible();
    await expectDetailsAboveActions();
    await headerBack.click();
    await expect(connectionList).toBeVisible();
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('legacy Feishu connections persist independent receipt and completion settings', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'legacy-feishu');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    await button('编辑').click();
    await expect(field('处理提示')).toHaveValue('reaction');
    await expect(field('回应表情')).toHaveValue('Typing');
    const completion = field('完成后添加 DONE 表情');
    await expect(completion).toBeVisible();
    await expect(completion).toBeChecked();
    await expect(field('回应表情').getByRole('option')).toHaveText(['⌨️ 打字', '👌 OK', '🤔 思考']);
    const cleanup = field('完成后撤下开始回执');
    await expect(cleanup).toBeChecked();
    await cleanup.uncheck();
    for (const mode of ['text', 'off', 'reaction']) {
      await field('处理提示').selectOption(mode);
      if (mode === 'reaction') {
        await field('回应表情').selectOption('THINKING');
      } else {
        await expect(field('回应表情')).toHaveCount(0);
      }
      await button('保存连接').click();
      await button('编辑').click();
      await expect(field('处理提示')).toHaveValue(mode);
      await expect(completion).toBeChecked();
      if (mode === 'off') await expect(cleanup).toHaveCount(0);
      else await expect(cleanup).not.toBeChecked();
    }
    await expect(field('回应表情')).toHaveValue('THINKING');
    await completion.uncheck();
    await button('保存连接').click();
    await button('编辑').click();
    await expect(completion).not.toBeChecked();
    await expect(field('回应表情')).toHaveValue('THINKING');
    await page.getByRole('region', { name: '连接操作' }).getByRole('button', { name: '返回连接列表' }).click();
    await button('新建连接').click();
    for (const channel of ['dingtalk', 'discord', 'telegram']) {
      await field('渠道').selectOption(channel);
      await expect(field('处理提示')).toHaveCount(0);
      await expect(field('回应表情')).toHaveCount(0);
      await expect(completion).toHaveCount(0);
      await expect(field('更新进度消息')).toBeChecked();
      await expect(field('最终答复位置')).toHaveValue('progress');
      await expect(field('进度详细程度')).toHaveValue('tools');
      await expect(field('进度卡片模板 ID')).toHaveCount(channel === 'dingtalk' ? 1 : 0);
    }
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('飞书关闭进度时暂停文字提示，保留已选偏好并允许改用表情', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'legacy-feishu');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const progress = page.getByLabel('更新进度消息', { exact: true });
    const receipt = page.getByLabel('处理提示', { exact: true });
    const text = receipt.getByRole('option', { name: '发送文字提示', exact: true });
    const paused = receipt.getByRole('option', { name: '文字提示已暂停（需开启「更新进度消息」）', exact: true });

    await button('编辑').click();
    await receipt.selectOption('text');
    await progress.uncheck();
    await expect(text).toHaveCount(0);
    await expect(paused).toHaveCount(1);
    await expect(receipt).toHaveValue('text');
    await button('保存连接').click();
    await button('编辑').click();
    await expect(paused).toHaveCount(1);
    await progress.check();
    await expect(receipt).toHaveValue('text');
    await expect(text).toHaveCount(1);

    await progress.uncheck();
    await receipt.selectOption('reaction');
    await expect(page.getByLabel('回应表情', { exact: true })).toBeVisible();
    await expect(text).toHaveCount(0);
    await expect(paused).toHaveCount(0);
    await progress.check();
    await expect(receipt).toHaveValue('reaction');
  } finally {
    await browser.close();
  }
});

test('进度设置按连接回读，关闭后隐藏从属项并保留钉钉模板与详情偏好', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    await button('新建连接').click();
    await field('渠道').selectOption('dingtalk');
    await field('连接名称').fill('钉钉模板测试');
    await field('启用连接').uncheck();
    await field('进度卡片模板 ID').fill(' card-example ');
    await field('最终答复位置').selectOption('reply');
    await field('进度详细程度').selectOption('stages');
    await field('更新进度消息').uncheck();
    for (const label of ['最终答复位置', '进度详细程度', '进度卡片模板 ID']) {
      await expect(field(label)).toHaveCount(0);
    }
    await button('保存连接').click();
    await expect(page.getByRole('heading', { name: '钉钉模板测试', exact: true })).toBeVisible();
    await expect(button('生成配对码')).toBeDisabled();
    await expect(field('更新进度消息')).not.toBeChecked();
    await expect(field('最终答复位置')).toHaveCount(0);
    await field('更新进度消息').check();
    await expect(field('最终答复位置')).toHaveValue('reply');
    await expect(field('进度详细程度')).toHaveValue('stages');
    await expect(field('进度卡片模板 ID')).toHaveValue('card-example');
    await field('进度卡片模板 ID').fill('');
    await button('保存连接').click();
    await button('编辑').click();
    await expect(field('更新进度消息')).toBeChecked();
    await expect(field('进度卡片模板 ID')).toHaveValue('');
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('group access modes preserve members and an empty blocklist allows everyone in that group', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'legacy-feishu');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    const groups = page.getByRole('region', { name: '已启用的群' });
    const editGroup = () => groups.getByRole('button', { name: '编辑', exact: true }).click();
    await button('编辑').click();
    await expect(groups.getByText('白名单 · 已列入 1 人', { exact: false })).toBeVisible();
    await editGroup();
    await expect(field('群授权模式')).toHaveValue('allowlist');
    await expect(field('允许调用的成员 ID')).toHaveValue('ou_saved');
    await expect(page.getByText(/仅连接所有者和名单内成员可在本群 @ 机器人/)).toBeVisible();
    await field('群授权模式').selectOption('blocklist');
    await expect(field('禁止调用的成员 ID')).toHaveValue('ou_saved');
    await field('从近期发送者中添加到黑名单').selectOption('ou_test');
    await expect(field('禁止调用的成员 ID')).toHaveValue('ou_saved, ou_test');
    await expect(page.getByText(/名单内成员（包括连接所有者）不能在本群调用/)).toBeVisible();
    await field('群授权模式').selectOption('allowlist');
    await expect(field('允许调用的成员 ID')).toHaveValue('ou_saved, ou_test');
    await field('群授权模式').selectOption('blocklist');
    await button('应用规则').click();
    await button('保存连接').click();
    await button('编辑').click();
    await expect(groups.getByText('黑名单 · 已禁止 2 人', { exact: false })).toBeVisible();
    await editGroup();
    await expect(field('群授权模式')).toHaveValue('blocklist');
    await expect(field('禁止调用的成员 ID')).toHaveValue('ou_saved, ou_test');
    await field('禁止调用的成员 ID').fill('');
    await button('应用规则').click();
    await button('保存连接').click();
    await button('编辑').click();
    await expect(groups.getByText('黑名单 · 所有群成员均可调用', { exact: false })).toBeVisible();
    await editGroup();
    await expect(field('群授权模式')).toHaveValue('blocklist');
    await expect(field('禁止调用的成员 ID')).toHaveValue('');
    await page.locator('#root').evaluate((root) => root.setAttribute('data-locale', 'en'));
    await expect(field('Group access mode')).toHaveValue('blocklist');
    await expect(field('Blocked member IDs')).toBeVisible();
    await expect(page.getByText(/Leave empty to let every group member mention the bot/)).toBeVisible();
    await field('Group access mode').selectOption('allowlist');
    await expect(field('Allowed member IDs')).toBeVisible();
    await expect(page.getByText(/Only the connection owner and listed members/)).toBeVisible();
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('an unavailable bound workspace prompts its owner to reselect the destination in settings', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'route-review');
    const warning = '有消息去向不可用，请重新选择。';
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const list = page.getByRole('region', { name: '机器人连接' });
    await expect(list.getByRole('alert')).toHaveText(warning);
    await button('编辑').click();
    const destinations = page.getByRole('region', { name: '默认消息去向' });
    await expect(destinations.getByText(warning, { exact: false })).toBeVisible();
    await page.getByRole('region', { name: '连接操作' }).getByRole('button', { name: '返回连接列表' }).click();
    await button('新建连接').click();
    await expect(page.getByText(warning, { exact: false })).toHaveCount(0);
  } finally {
    await browser.close();
  }
});
