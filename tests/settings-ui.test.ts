import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';
import { chromium, expect, type Browser, type Locator, type Page } from '@playwright/test';
import { PLUGIN_NAME } from '../shared/identity.ts';

async function openSettings(
  browser: Browser,
  fixture: 'empty' | 'legacy-feishu' | 'route-review' | 'connection-error' | 'dispatch-blocked' | 'pair-once-fails' | 'large-catalog' | 'group-names' | 'feishu-private-access' | 'feishu-slow-senders' | 'two-connections' | 'copy-connections' | 'connection-tabs' = 'empty',
  locale = 'zh-CN',
  { hostDetails = false, surface = 'settings', viewport = { width: 390, height: 844 }, useClock = false } = {},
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
          build.onResolve({ filter: /^react-native$/ }, () => ({ path: controls }));
        },
      },
    ],
  });
  const page = await browser.newPage({ viewport });
  if (useClock) await page.clock.install();
  const workspaceStyle = surface === 'workspace' ? '<style>html, body, #root { height: 100%; margin: 0; }</style>' : '';
  const plugin = `${workspaceStyle}<div id="root" data-fixture="${fixture}" data-locale="${locale}" data-surface="${surface}"></div>`;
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

function picker(scope: Page | Locator, label: string) {
  return scope.getByRole('combobox', { name: label, exact: true });
}

async function chooseFromPicker(page: Page, label: string, option: string, scope: Page | Locator = page) {
  await picker(scope, label).click();
  const list = page.getByRole('listbox', { name: label, exact: true });
  await list.getByRole('option', { name: option, exact: true }).click();
  await expect(list).toBeHidden();
}

async function expectPickerOptions(page: Page, label: string, options: string[]) {
  await picker(page, label).click();
  const list = page.getByRole('listbox', { name: label, exact: true });
  await expect(list.getByRole('option')).toHaveText(options);
  await list.press('Escape');
  await expect(list).toBeHidden();
}

test('the first connection stays selected and Save only enables for a change', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'feishu-private-access');
    const name = page.getByRole('textbox', { name: '连接名称', exact: true });
    const save = page.getByRole('button', { name: '保存连接', exact: true });
    await expect(name).toHaveValue('飞书私聊测试', { timeout: 2000 });
    await expect(save).toBeDisabled();
    await name.fill('  飞书私聊测试  ');
    await expect(save).toBeDisabled();
    await name.fill('飞书私聊测试调整');
    await expect(save).toBeEnabled();
    await name.fill('飞书私聊测试');
    await expect(save).toBeDisabled();
    await name.fill('飞书私聊测试调整');
    await save.click();
    await expect(page.locator('#root')).toHaveAttribute('data-rpc-mutations', 'save');
    await expect(name).toHaveValue('飞书私聊测试调整');
    await expect(save).toBeDisabled();
    await name.fill('飞书私聊测试');
    await expect(save).toBeEnabled();
    await name.fill('飞书私聊测试调整');
    await expect(save).toBeDisabled();
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('the workspace panel keeps the draft until switching connections is confirmed', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'two-connections', 'zh-CN', {
      surface: 'workspace',
      viewport: { width: 1120, height: 760 },
    });
    const root = page.locator('#root');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const name = page.getByRole('textbox', { name: '连接名称', exact: true });
    await expect(name).toHaveValue('已有的飞书机器人', { timeout: 2000 });
    const other = button('备用 Discord');
    await expect(other).toBeVisible();
    const [sidebar, form] = await Promise.all([other.boundingBox(), name.boundingBox()]);
    assert.ok(sidebar && form && sidebar.x + sidebar.width <= form.x);

    const rule = page.getByRole('region', { name: '编辑群规则', exact: true });
    await page.getByRole('region', { name: '已启用的群', exact: true })
      .getByRole('button', { name: '编辑', exact: true }).click();
    await rule.getByRole('textbox', { name: '允许调用的成员 ID', exact: true }).fill('ou_saved, ou_new');
    await expect(root).toHaveAttribute('data-modified', 'true');
    await rule.getByRole('button', { name: '取消', exact: true }).click();
    await expect(root).toHaveAttribute('data-modified', 'false');

    await name.fill('尚未保存的名称');
    await expect(root).toHaveAttribute('data-modified', 'true');
    await other.click();
    await button('继续编辑').click();
    await expect(name).toHaveValue('尚未保存的名称');
    await expect(root).toHaveAttribute('data-modified', 'true');
    await other.click();
    await button('放弃修改').click();
    await expect(name).toHaveValue('备用 Discord');
    await expect(root).toHaveAttribute('data-modified', 'false');

    await page.setViewportSize({ width: 390, height: 760 });
    await root.evaluate((element) => element.setAttribute('data-list-unavailable', 'true'));
    await button('新建连接').click();
    await expect(name).toHaveValue('');
    await expect(button('重试')).toBeVisible({ timeout: 6500 });
    await button('取消').click();
    await expect(name).toHaveValue('备用 Discord');
    await root.evaluate((element) => element.removeAttribute('data-list-unavailable'));
    await button('重试').click();

    await button('已有的飞书机器人').click();
    await expect(name).toHaveValue('已有的飞书机器人');
    await button('新建连接').click();
    await expect(name).toHaveValue('');
    await button('取消').click();
    await expect(name).toHaveValue('已有的飞书机器人');
    assert.equal(await root.getAttribute('data-rpc-mutations'), null);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('copying a saved connection preserves preferences and creates a separate disabled connection', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'copy-connections', 'zh-CN', {
      surface: 'workspace',
      viewport: { width: 1000, height: 740 },
    });
    const root = page.locator('#root');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    const copy = button('复制 项目答疑');
    const dialog = page.getByRole('dialog');

    await expect(field('连接名称')).toHaveValue('备用 Discord');
    await field('连接名称').fill('备用机器人未保存的修改');
    await copy.click();
    await expect(dialog.getByRole('button', { name: '继续编辑' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(field('连接名称')).toHaveValue('备用机器人未保存的修改');
    await copy.click();
    await dialog.getByRole('button', { name: '放弃修改' }).click();
    await expect(field('连接名称')).toHaveValue('项目答疑（副本）');
    await expect(field('启用连接')).not.toBeChecked();
    await expect(field('App ID')).toHaveValue('');
    await expect(field('App Secret')).toHaveValue('');
    await expect(field('消息去向')).toHaveValue('');
    await expect(page.getByText('oc_test', { exact: true })).toHaveCount(0);
    await expect(page.getByText('ou_saved', { exact: true })).toHaveCount(0);
    await expect(picker(page, '最终答复位置')).toHaveText('另发一条回复');
    await expect(picker(page, '回应表情')).toHaveText('🤔 思考');
    await expect(root).toHaveAttribute('data-modified', 'true');
    await expect(root).not.toHaveAttribute('data-rpc-mutations');

    await button('取消').click();
    await expect(field('连接名称')).toHaveValue('备用 Discord');
    await copy.click();
    await button('保存连接').click();
    await expect(button('项目答疑（副本）')).toHaveAttribute('aria-current', 'true');
    await expect(root).toHaveAttribute('data-rpc-mutations', 'save');
    await expect(root).toHaveAttribute('data-modified', 'false');
    await button('项目答疑').click();
    await expect(field('启用连接')).toBeChecked();
    await expect(field('消息去向')).toHaveValue('agent');
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('the narrow connection tabs wrap and keep the same avatars, statuses and actions as the sidebar', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'connection-tabs', 'zh-CN', {
      viewport: { width: 1040, height: 780 },
    });
    const navigation = page.getByRole('complementary', { name: '机器人连接' });
    const feishu = navigation.getByRole('button', { name: '研发项目的飞书机器人', exact: true });
    const discord = navigation.getByRole('button', { name: 'Discord community team', exact: true });
    const copyDiscord = navigation.getByRole('button', { name: '复制 Discord community team', exact: true });
    const newConnection = navigation.getByRole('button', { name: '新建连接', exact: true });
    const names = ['研发项目的飞书机器人', '技术支持的钉钉机器人', 'Discord community team', 'Telegram support assistant'];

    for (const width of [1040, 320]) {
      await page.setViewportSize({ width, height: 780 });
      await expect(feishu.getByText('研', { exact: true })).toBeVisible();
      await expect(discord.locator('img')).toHaveJSProperty('naturalWidth', 1);
      await expect(discord.getByText('Discord · 已停用', { exact: true })).toBeVisible();
      await expect(copyDiscord).toBeVisible();
      await expect(newConnection).toBeVisible();
    }

    const labels = await Promise.all(names.map((name) => navigation.getByRole('button', { name, exact: true }).boundingBox()));
    assert.ok(new Set(labels.map((box) => box?.y)).size > 1);
    assert.equal(await navigation.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
    await expect(navigation.getByText('机器人连接', { exact: true })).toHaveCount(0);
    await expect(navigation.getByRole('combobox')).toHaveCount(0);
    await discord.click();
    await expect(discord).toHaveAttribute('aria-current', 'true');
  } finally {
    await browser.close();
  }
});

test('selecting an existing connection keeps the scroll position in narrow layouts', async () => {
  const browser = await chromium.launch();
  try {
    for (const surface of ['workspace', 'settings'] as const) {
      const page = await openSettings(browser, 'connection-tabs', 'zh-CN', {
        surface,
        hostDetails: surface === 'settings',
        viewport: { width: 390, height: 620 },
      });
      const scroller = surface === 'workspace'
        ? page.locator('.paseo-channels-layout')
        : page.getByTestId('settings-detail-scroll-body');
      const name = page.getByRole('textbox', { name: '连接名称', exact: true });
      const next = page.getByRole('button', { name: 'Telegram support assistant', exact: true });
      await expect(name).toHaveValue('研发项目的飞书机器人');
      const scrollTop = await scroller.evaluate((element) => {
        element.scrollTop = 30;
        return element.scrollTop;
      });
      assert.equal(scrollTop, 30);
      await expect(next).toBeInViewport({ ratio: 1 });

      await next.click();
      await expect(name).toHaveValue('Telegram support assistant');
      await expect(next).toBeInViewport({ ratio: 1 });
      assert.equal(await scroller.evaluate((element) => element.scrollTop), scrollTop, surface);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('narrow connection tabs and New connection stay at the top while the form scrolls', async () => {
  const browser = await chromium.launch();
  try {
    for (const surface of ['workspace', 'settings'] as const) {
      const page = await openSettings(browser, 'connection-tabs', 'zh-CN', {
        surface,
        hostDetails: surface === 'settings',
        viewport: { width: 320, height: 420 },
      });
      const scroller = surface === 'workspace'
        ? page.locator('.paseo-channels-layout')
        : page.getByTestId('settings-detail-scroll-body');
      const navigation = page.getByRole('complementary', { name: '机器人连接' });
      const form = page.getByRole('heading', { name: '研发项目的飞书机器人', exact: true });
      const add = navigation.getByRole('button', { name: '新建连接', exact: true });
      const last = navigation.getByRole('button', { name: 'Telegram support assistant', exact: true });
      const top = (element: Locator) => element.evaluate((node) => node.getBoundingClientRect().top);
      const scrollForm = (where: number) => scroller.evaluate((node, offset) => { node.scrollTop = offset; }, where);
      await expect(form).toBeAttached();
      await scrollForm(100);
      const formTop = await top(form);
      await scrollForm(350);
      assert.equal(await top(navigation), await top(scroller), surface);
      assert.ok(await top(form) < formTop, surface);
      await expect(add).toBeInViewport({ ratio: 1 });

      // The full list is still reachable when the header is capped in a short viewport.
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 1 });
      assert.equal(await scroller.evaluate((node) => node.scrollTop), 350, surface);
      await add.click();
      const draftTitle = page.getByRole('heading', { name: '新建机器人连接', exact: true });
      await expect(draftTitle).toBeInViewport({ ratio: 1 });
      const headerBottom = await navigation.evaluate((node) => node.getBoundingClientRect().bottom);
      assert.ok(await top(draftTitle) >= headerBottom, surface);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});

test('an avatar stays visible through a failed replacement and retries while online', async () => {
  const browser = await chromium.launch();
  let failReplacement = () => {};
  const waitToFail = new Promise<void>((resolve) => { failReplacement = resolve; });
  try {
    const page = await openSettings(browser, 'connection-tabs', 'zh-CN', { useClock: true });
    const connection = page.getByRole('button', { name: 'Discord community team', exact: true });
    const original = connection.locator('img[src^="data:"]');
    await expect(original).toBeVisible();
    const dataUrl = await original.getAttribute('src');
    assert.ok(dataUrl);
    const replacementUrl = 'https://avatars.test/discord.png';
    const replacement = connection.locator(`img[src="${replacementUrl}"]`);
    let requests = 0;
    await page.route(replacementUrl, async (route) => {
      if (++requests === 1) {
        await waitToFail;
        await route.abort();
      } else {
        await route.fulfill({ contentType: 'image/png', body: Buffer.from(dataUrl.split(',')[1], 'base64') });
      }
    });
    const root = page.locator('#root');
    await root.evaluate((element, url) => element.setAttribute('data-avatar-override', url), replacementUrl);
    await page.clock.runFor(5_000);
    await expect(replacement).toBeAttached();
    await expect(replacement).toBeHidden();
    await expect(original).toBeVisible();

    failReplacement();
    await expect(replacement).toHaveCount(0);
    await expect(original).toBeVisible();
    await expect(connection).toHaveAttribute('aria-description', 'Discord · 已连接');
    assert.equal(requests, 1);

    await page.clock.runFor(30_000);
    await expect(replacement).toBeVisible();
    await expect(original).toHaveCount(0);
    assert.equal(requests, 2);

    await root.evaluate((element) => element.setAttribute('data-avatar-override', ''));
    await page.clock.runFor(5_000);
    await expect(connection.getByText('D', { exact: true })).toBeVisible();
    await expect(connection.locator('img')).toHaveCount(0);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    failReplacement();
    await browser.close();
  }
});

test('feedback menus reopen with the selected option highlighted and keep selection during keyboard navigation', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'empty', 'en');
    await page.getByRole('button', { name: 'New connection', exact: true }).click();
    for (const [label, firstLabel, secondLabel] of [
      ['Final reply location', 'In the progress message', 'In a separate reply'],
      ['Progress detail', 'Stages only', 'Stages and tools'],
    ]) {
      const trigger = picker(page, label);
      const list = page.getByRole('listbox', { name: label, exact: true });
      const first = list.getByRole('option', { name: firstLabel, exact: true });
      const second = list.getByRole('option', { name: secondLabel, exact: true });
      await trigger.click();
      await expect(list).toBeVisible({ timeout: 2000 });
      await first.click();
      await chooseFromPicker(page, label, secondLabel);
      await trigger.press('ArrowDown');
      await expect(list).toBeFocused();
      await expect(page.getByRole('searchbox')).toHaveCount(0);
      await expect(second).toHaveAttribute('aria-selected', 'true');
      await expect(second).toHaveAttribute('data-active', 'true');
      await expect(second).toHaveCSS('background-color', 'rgb(234, 234, 234)');
      await expect(first).toHaveAttribute('aria-selected', 'false');
      await expect(first).toHaveAttribute('data-active', 'false');
      await expect(first).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

      await list.press('ArrowUp');
      await expect(first).toHaveAttribute('data-active', 'true');
      await expect(first).toHaveAttribute('aria-selected', 'false');
      await expect(second).toHaveAttribute('data-active', 'false');
      await expect(second).toHaveAttribute('aria-selected', 'true');
      await list.press('Escape');
      await expect(list).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveText(secondLabel);
      await trigger.click();
      await expect(second).toHaveAttribute('data-active', 'true');
      await expect(second).toHaveAttribute('aria-selected', 'true');
      await list.press('ArrowUp');
      await list.press('Enter');
      await expect(list).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveText(firstLabel);
    }
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('new Feishu connections open one application for send, receive and history permissions', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser);
    const root = page.locator('#root');
    await page.getByRole('button', { name: '新建连接', exact: true }).click();
    const apply = page.getByRole('button', { name: '申请权限', exact: true });
    await expect(apply).toBeDisabled({ timeout: 2000 });
    await page.getByLabel('App ID', { exact: true }).fill('  cli_draft  ');
    await page.getByLabel('App Secret', { exact: true }).fill('SYNTHETIC_SECRET');
    await apply.click();
    await expect(root).toHaveAttribute('data-external-url', /^https:\/\/open\.feishu\.cn\/page\/scope-apply\?/);
    const url = new URL((await root.getAttribute('data-external-url'))!);
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      clientID: 'cli_draft',
      scopes: 'im:message.p2p_msg:readonly,im:message.group_msg,im:message:send_as_bot,im:message:readonly',
    });
    assert.equal(await root.getAttribute('data-rpc-mutations'), null);
    await page.getByLabel('渠道', { exact: true }).selectOption('discord');
    await expect(apply).toHaveCount(0);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('saved Feishu connections can request permissions without refilling credentials', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'feishu-private-access');
    const root = page.locator('#root');
    const appId = page.getByLabel('App ID', { exact: true });
    const appSecret = page.getByLabel('App Secret', { exact: true });
    await expect(appId).toHaveValue('');
    await expect(appSecret).toHaveValue('');
    const apply = page.getByRole('button', { name: '申请权限', exact: true });
    await expect(apply).toBeEnabled({ timeout: 2000 });
    await apply.click();
    await expect(root).toHaveAttribute('data-external-url', /clientID=cli_saved/);
    await expect(appId).toHaveValue('');
    await expect(appSecret).toHaveValue('');
    assert.equal(await root.getAttribute('data-rpc-mutations'), null);

    await appId.fill('cli_replacement');
    await apply.click();
    await expect(root).toHaveAttribute('data-external-url', /clientID=cli_replacement/);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('Feishu pairing shows the owner name next to the ID and falls back to the ID', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'feishu-private-access', 'en');
    await expect(page.getByText('Paired owner ou_owner', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'New connection', exact: true }).click();
    await page.locator('#root').evaluate((root: HTMLElement) => { root.dataset.ownerName = '李同事'; });
    await page.getByRole('region', { name: 'Connection actions' })
      .getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByText('Paired owner 李同事 · ou_owner', { exact: true })).toBeVisible();
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('Feishu direct message rules can choose or edit a recent sender and warn about existing chat history', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'feishu-private-access', 'en');
    await page.getByRole('button', { name: 'Add direct message', exact: true }).click();
    const edit = page.getByRole('region', { name: 'Edit direct message destination' });
    const sender = edit.getByRole('textbox', { name: 'Sender ID' });
    const label = 'Choose a recent sender';
    const search = page.getByRole('searchbox', { name: 'Search options' });
    const list = page.getByRole('listbox', { name: label });
    await picker(edit, label).click();
    await search.fill('小李');
    await expect(list.getByRole('option')).toHaveText('小李');
    await search.fill('ou_recent');
    await list.getByRole('option', { name: '小李', exact: true }).click();
    await expect(sender).toHaveValue('ou_recent');
    await chooseFromPicker(page, label, 'ou_unknown', edit);
    await expect(sender).toHaveValue('ou_unknown');

    await chooseFromPicker(page, 'Paseo chat', '发布聊天', edit);
    const caveat = edit.getByText('This sender’s requests use the existing chat history, even when sharing is off.');
    await expect(edit.getByLabel('Allow multiple messaging conversations to share this agent')).not.toBeChecked();
    await expect(caveat).toBeVisible();
    await sender.fill('ou_owner');
    await expect(caveat).toBeHidden();
    await sender.fill('ou_manual');
    await expect(caveat).toBeVisible();
    await edit.getByRole('button', { name: 'Apply rule' }).click();
    await expect(page.getByRole('region', { name: 'Direct message destinations' }).getByText('ou_manual')).toBeVisible();
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('Feishu recent sender IDs are usable while names load and stay available if name lookup fails', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'feishu-slow-senders', 'en');
    const root = page.locator('#root');
    await page.getByRole('button', { name: 'Add direct message', exact: true }).click();
    const edit = page.getByRole('region', { name: 'Edit direct message destination' });
    const trigger = picker(edit, 'Choose a recent sender');
    const sender = edit.getByRole('textbox', { name: 'Sender ID' });
    await expect(trigger).toBeVisible({ timeout: 2000 });
    await trigger.click();
    await page.getByRole('searchbox', { name: 'Search options' }).fill('ou_recent');
    await page.getByRole('option', { name: 'ou_recent', exact: true }).click();
    await expect(sender).toHaveValue('ou_recent');
    await root.evaluate((element) => { element.dataset.senderNames = 'fail'; });
    await chooseFromPicker(page, 'Choose a recent sender', 'ou_unknown', edit);
    await expect(sender).toHaveValue('ou_unknown');

    await root.evaluate((element) => { element.dataset.senderNames = 'resolve'; });
    await edit.getByRole('button', { name: 'Refresh', exact: true }).click();
    await trigger.click();
    const list = page.getByRole('listbox', { name: 'Choose a recent sender' });
    await expect(list.getByRole('option', { name: '小李' })).toBeVisible();
    await expect(list.getByRole('option', { name: 'ou_unknown' })).toBeVisible();
    await expect(list.getByRole('option', { name: 'ou_refreshed' })).toBeVisible();
    await expect(list.getByRole('option', { name: '临时候选' })).toHaveCount(0);
    await expect(sender).toHaveValue('ou_unknown');
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('new Feishu connections show the existing chat history and exclusive binding effects of a default destination', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'empty', 'en');
    await page.getByRole('button', { name: 'New connection', exact: true }).click();
    const destination = page.getByRole('region', { name: 'Default destination', exact: true });
    await destination.getByLabel('Message destination').selectOption('agent');
    await chooseFromPicker(page, 'Paseo chat', '发布聊天', destination);
    const history = destination.getByText(/can use this chat’s existing history/);
    const exclusive = destination.getByText(/only the first conversation bound to this chat/);
    await expect(history).toBeVisible();
    await expect(exclusive).toBeVisible();
    await destination.getByLabel('Allow multiple messaging conversations to share this agent').check();
    await expect(history).toBeVisible();
    await expect(exclusive).toHaveCount(0);
    await page.getByLabel('Channel', { exact: true }).selectOption('discord');
    await expect(history).toHaveCount(0);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('an existing paired Feishu connection enables platform direct message access only after confirming the current destinations and saving', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'feishu-private-access');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const review = page.getByRole('region', { name: '飞书私聊使用范围' });
    const root = page.locator('#root');
    await expect(review.getByText(/默认消息去向.*发布聊天/)).toBeVisible();
    await expect(review.getByText(/ou_saved.*研发工作区/)).toBeVisible();
    await expect(review.getByText(/只有最先绑定到这个聊天的会话可以使用它/)).toBeVisible();

    await expect(button('保存连接')).toBeDisabled();
    await review.getByRole('button', { name: '确认使用飞书范围' }).click();
    await expect(button('保存连接')).toBeEnabled();
    assert.equal(await root.getAttribute('data-rpc-mutations'), null);
    await expect(review.getByText(/保存连接后生效/)).toBeVisible();

    await page.getByRole('region', { name: '默认消息去向' }).getByLabel('消息去向').selectOption('');
    await expect(review.getByText(/默认消息去向.*暂不转发/)).toBeVisible();
    await expect(review.getByRole('button', { name: '确认使用飞书范围' })).toBeEnabled();
    await button('保存连接').click();
    await expect(button('保存连接')).toBeDisabled();
    await expect(review.getByText(/默认消息去向.*暂不转发/)).toBeVisible();
    await review.getByRole('button', { name: '确认使用飞书范围' }).click();
    await button('保存连接').click();
    await expect(page.getByRole('heading', { name: '飞书私聊测试' })).toBeVisible();
    await expect(review).toHaveCount(0);
    const destination = page.getByRole('region', { name: '默认消息去向' });
    await destination.getByLabel('消息去向').selectOption('agent');
    await chooseFromPicker(page, 'Paseo 聊天', '发布聊天', destination);
    await expect(destination.getByText(/只有最先绑定到这个聊天的会话可以使用它/)).toBeVisible();
    await page.getByLabel('连接名称', { exact: true }).fill('飞书私聊已启用');
    await button('保存连接').click();
    await expect(page.getByRole('heading', { name: '飞书私聊已启用' })).toBeVisible();
    await expect(review).toHaveCount(0);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('catalog pickers keep long lists in view and search by name and ID', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'large-catalog', 'zh-CN', { hostDetails: true });
    const viewport = { width: 390, height: 440 };
    await page.setViewportSize(viewport);
    await page.getByRole('button', { name: '新建连接', exact: true }).click();
    await page.getByLabel('消息去向', { exact: true }).selectOption('agent');
    const trigger = picker(page, 'Paseo 聊天');
    await trigger.click();

    const search = page.getByRole('searchbox', { name: '搜索选项', exact: true });
    const list = page.getByRole('listbox', { name: 'Paseo 聊天', exact: true });
    await expect(search).toBeFocused();
    await expect(list.getByRole('option', { name: '验收聊天 80', exact: true })).toHaveCount(1);
    const [bounds, scroll] = await Promise.all([
      list.boundingBox(),
      list.evaluate((element) => ({
        overflow: getComputedStyle(element).overflowY,
        contentHeight: element.scrollHeight,
        visibleHeight: element.clientHeight,
      })),
    ]);
    assert.ok(bounds && bounds.y >= 0 && bounds.y + bounds.height <= viewport.height);
    assert.match(scroll.overflow, /^(auto|scroll)$/);
    assert.ok(scroll.contentHeight > scroll.visibleHeight);
    await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(list.getByRole('option', { name: '验收聊天 80', exact: true })).toBeInViewport();
    await expect(search).toBeInViewport();

    await search.fill('不存在的聊天');
    await expect(list.getByRole('option')).toHaveCount(0);
    await expect(page.getByText('没有匹配的选项', { exact: true })).toBeVisible();
    await search.fill('验收聊天 80');
    await expect(list.getByRole('option')).toHaveText('验收聊天 80');
    await search.fill('FIXTURE-AGENT-53');
    await expect(list.getByRole('option')).toHaveText('验收聊天 53');
    await search.press('ArrowDown');
    await search.press('Enter');
    await expect(list).toBeHidden();
    await expect(trigger).toHaveText('验收聊天 53');
    await expect(trigger).toBeFocused();

    await trigger.click();
    await expect(search).toHaveValue('');
    const selected = list.getByRole('option', { name: '验收聊天 53', exact: true });
    await expect(selected).toHaveAttribute('aria-selected', 'true');
    await expect(selected).toBeInViewport();
    await search.press('Escape');
    await expect(list).toBeHidden();
    await expect(trigger).toBeFocused();

    await page.getByLabel('消息去向', { exact: true }).selectOption('workspace');
    await picker(page, '工作区').click();
    await search.fill('fixture-workspace-76');
    await page.getByRole('listbox', { name: '工作区', exact: true })
      .getByRole('option', { name: '验收工作区 76', exact: true }).click();
    await expect(picker(page, '工作区')).toHaveText('验收工作区 76');
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('settings show the failed connection stage and error code in the host language', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'connection-error', 'en');
    await expect(page.getByRole('alert')).toHaveText(/Could not load the Feishu SDK.*MODULE_NOT_FOUND/);
    await page.locator('#root').evaluate((root) => root.setAttribute('data-locale', 'zh-CN'));
    await expect(page.getByRole('alert')).toHaveText(/无法加载飞书 SDK.*MODULE_NOT_FOUND/);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('settings show a blocked dispatch on a connected bot and clear it after recovery', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'dispatch-blocked', 'zh-CN', { useClock: true });
    await expect(page.getByRole('alert')).toHaveText(/飞书已连接，Paseo 暂不可用/);
    await page.locator('#root').evaluate((root) => root.setAttribute('data-dispatch-recovered', 'true'));
    await page.clock.runFor(5_000);
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally {
    await browser.close();
  }
});

test('settings use the host language and keep the draft when it changes', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'empty', 'en');
    await expect(page.getByRole('complementary', { name: 'Bot connections' })).toBeVisible();
    await page.getByRole('button', { name: 'New connection', exact: true }).click();
    await page.getByLabel('Connection name').fill('Engineering assistant');
    await expect(page.getByRole('option', { name: 'Feishu', exact: true })).toHaveCount(1);
    await expect(picker(page, 'Acknowledgement reaction')).toHaveText('⌨️ Typing');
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

test('new connections generate a pairing code in one click once their required fields are filled', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    const generateCode = button('保存并生成配对码');
    const root = page.locator('#root');

    await button('新建连接').click();
    await expect(generateCode).toBeDisabled();
    await field('App ID').fill('test_id');
    await field('App Secret').fill('SYNTHETIC');
    await expect(generateCode).toBeDisabled();
    await field('连接名称').fill('飞书配对测试');
    await expect(generateCode).toBeEnabled();
    await field('启用连接').uncheck();
    await expect(generateCode).toBeDisabled();
    await field('启用连接').check();
    await expect(generateCode).toBeEnabled();
    await field('渠道').selectOption('discord');
    await expect(generateCode).toBeDisabled();
    await field('渠道').selectOption('feishu');
    await expect(generateCode).toBeDisabled();
    await field('App ID').fill('test_id');
    await field('App Secret').fill(' ');
    await expect(generateCode).toBeDisabled();
    await field('App Secret').fill('SYNTHETIC');
    await expect(generateCode).toBeEnabled();

    await root.evaluate((element) => element.setAttribute('data-pair-paused', 'true'));
    await generateCode.click();
    await expect(page.getByRole('heading', { name: '飞书配对测试', exact: true })).toBeVisible();
    await expect(button('生成配对码')).toBeDisabled();
    await expect(page.getByText('正在生成配对码…')).toBeVisible();
    await field('连接名称').fill('飞书配对测试修改');
    await expect(button('保存连接')).toBeDisabled({ timeout: 1500 });
    await root.evaluate((element) => element.removeAttribute('data-pair-paused'));
    await expect(page.getByText('12345678', { exact: false })).toBeVisible();
    await expect(field('连接名称')).toHaveValue('飞书配对测试修改');
    await expect(button('保存连接')).toBeEnabled();
    await expect(field('App ID')).toHaveValue('');
    await expect(field('App Secret')).toHaveValue('');
    await expect(root).toHaveAttribute('data-rpc-mutations', 'save,pair');
    await button('重新生成').click();
    await expect(root).toHaveAttribute('data-rpc-mutations', 'save,pair,pair');
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('an existing connection can generate a pairing code while its unsaved enable setting is off', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'connection-error');
    const enabled = page.getByRole('checkbox', { name: '启用连接', exact: true });
    const save = page.getByRole('button', { name: '保存连接', exact: true });
    const generate = page.getByRole('button', { name: '生成配对码', exact: true });

    await enabled.uncheck();
    await expect(generate).toBeEnabled({ timeout: 1500 });
    await generate.click();
    await expect(page.getByText('12345678', { exact: false })).toBeVisible();
    await expect(page.locator('#root')).toHaveAttribute('data-rpc-mutations', 'pair');
    await expect(enabled).not.toBeChecked();
    await expect(save).toBeEnabled();
  } finally {
    await browser.close();
  }
});

test('pairing failure after the first save allows a retry without creating another connection', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'pair-once-fails');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    const generateCode = button('保存并生成配对码');
    const root = page.locator('#root');

    await button('新建连接').click();
    await field('连接名称').fill('飞书重试测试');
    await field('App ID').fill('test_id');
    await field('App Secret').fill('SYNTHETIC');
    await expect(generateCode).toBeEnabled();
    await generateCode.click();
    await expect(page.getByText('生成配对码失败，请检查连接后重试。', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: '飞书重试测试', exact: true })).toBeVisible();
    await expect(field('App Secret')).toHaveValue('');
    await expect(root).toHaveAttribute('data-rpc-mutations', 'save,pair');

    await button('生成配对码').click();
    await expect(page.getByText('12345678', { exact: false })).toBeVisible();
    await expect(root).toHaveAttribute('data-rpc-mutations', 'save,pair,pair');
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('settings saves credentials write-only, validates provider options and routes topic replies per group', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'empty', 'zh-CN', { hostDetails: true });
    await page.setViewportSize({ width: 390, height: 300 });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByLabel(name, { exact: true });
    const saveAndPair = button('保存并生成配对码');
    const generateCode = button('生成配对码');
    async function expectConnectionSetupOrder(pairingLabel: string) {
      const controls = field('启用连接')
        .or(field('App ID'))
        .or(field('App Secret'))
        .or(button(pairingLabel))
        .or(field('更新进度消息'));
      const labels = await controls.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('aria-label') ?? element.textContent),
      );
      assert.deepEqual(labels, ['启用连接', 'App ID', 'App Secret', pairingLabel, '更新进度消息']);
    }
    await button('新建连接').click();
    await expect(saveAndPair).toBeDisabled();
    await expectConnectionSetupOrder('保存并生成配对码');
    const credentials = page.getByRole('group', { name: '机器人凭据', exact: true });
    await expect(credentials.getByLabel('App ID', { exact: true })).toBeVisible();
    await expect(credentials.getByLabel('App Secret', { exact: true })).toBeVisible();
    await expect(page.getByText('填写连接名称和凭据后，生成配对码时会先保存连接。')).toBeVisible();
    await expect(picker(page, '处理提示')).toHaveText('在原消息上回应表情');
    await expect(picker(page, '回应表情')).toHaveText('⌨️ 打字');
    await expect(field('完成后添加 DONE 表情')).toBeChecked();
    await expect(field('接收图片和文件')).toBeChecked();
    await chooseFromPicker(page, '回应表情', '👌 OK');
    await field('连接名称').fill('飞书测试');
    await field('App ID').fill('test_id');
    await expect(field('App Secret')).toHaveAttribute('type', 'password');
    await field('App Secret').fill('SYNTHETIC');
    await field('消息去向').selectOption('project');
    await chooseFromPicker(page, '项目', '研发项目');
    await field('创建独立 Git worktree').check();
    await chooseFromPicker(page, '基准分支', 'main');
    await chooseFromPicker(page, 'Provider', 'Codex');
    await chooseFromPicker(page, '模型', '模型一');
    await saveAndPair.click();
    await expect(page.getByText('请选择该模型支持的思考强度')).toBeVisible();
    await expect(saveAndPair).toBeEnabled();
    await expect(page.locator('#root')).not.toHaveAttribute('data-rpc-mutations', /.+/);
    await chooseFromPicker(page, '思考强度', '高');
    await chooseFromPicker(page, '运行模式', '只读');
    await page.getByTestId('settings-detail-scroll-body').evaluate((body) => {
      body.scrollTop = body.scrollHeight;
    });
    await expect(saveAndPair).not.toBeInViewport();
    await button('保存连接').click();
    await expect(page.getByRole('heading', { name: '飞书测试', exact: true })).toBeVisible();
    await expect(generateCode).toBeEnabled();
    await expect(generateCode).toBeInViewport();
    await expectConnectionSetupOrder('生成配对码');
    const savedCredentials = page.getByRole('group', { name: '凭据已配置', exact: true });
    await expect(savedCredentials.getByText('留空沿用已保存的凭据。更新时请填写所有凭据字段。')).toBeVisible();
    await expect(savedCredentials.getByLabel('App ID', { exact: true })).toHaveValue('');
    await expect(field('App Secret')).toHaveValue('');
    await expect(picker(page, '回应表情')).toHaveText('👌 OK');
    await expect(picker(page, '基准分支')).toHaveText('main');
    await expect(picker(page, '思考强度')).toHaveText('高');
    await generateCode.click();
    await expect(page.getByText('12345678', { exact: false })).toBeVisible();
    await button('添加群').click();
    await chooseFromPicker(page, '选择最近的群', '测试群');
    await chooseFromPicker(page, '从近期发送者中添加到白名单', 'ou_test');
    await page.getByLabel('每个话题独立会话').check();
    await button('应用规则').click();
    await button('保存连接').click();
    await expect(button('保存连接')).toBeDisabled();
    const group = page.getByRole('region', { name: '已启用的群' });
    await group.getByRole('button', { name: '编辑' }).click();
    await expect(field('群 ID')).toHaveValue('oc_test');
    await expect(field('允许调用的成员 ID')).toHaveValue('ou_test');
    await expect(field('每个话题独立会话')).toBeChecked();
    const editGroup = page.getByRole('region', { name: '编辑群规则' });
    await editGroup.getByLabel('消息去向').selectOption('agent');
    await chooseFromPicker(page, 'Paseo 聊天', '发布聊天', editGroup);
    await expect(editGroup.getByText('研发 Codex / O4')).toBeVisible();
    await expect(editGroup.getByLabel('每个话题独立会话')).toHaveCount(0);
    await editGroup.getByLabel('允许多个 IM 会话共享').check();
    await button('应用规则').click();
    await field('消息去向').selectOption('workspace');
    await chooseFromPicker(page, '工作区', '研发工作区');
    await field('创建 agent 的方式').selectOption('profile');
    await chooseFromPicker(page, '智能体配置文件', '测试助手');
    await expect(page.getByText('测试助手 Codex / Quick / Default')).toBeVisible();
    await field('启用连接').uncheck();
    await button('保存连接').click();
    await expect(button('保存连接')).toBeDisabled();
    await expect(field('启用连接')).not.toBeChecked();
    await button('移除').click();
    await button('确认移除').click();
    await expect(button('新建连接')).toBeVisible();
    await expect(field('连接名称')).toHaveCount(0);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('connection actions stay in view while scrolling and leave host details reachable', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'legacy-feishu', 'zh-CN', { hostDetails: true });
    const viewport = { width: 390, height: 300 };
    await page.setViewportSize(viewport);
    const actions = page.getByRole('region', { name: '连接操作' });
    const scrollBody = page.getByTestId('settings-detail-scroll-body');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const details = page.getByRole('region', { name: '插件详情' });
    async function expectHostDetailsReachable() {
      await scrollBody.evaluate((body) => body.scrollTo({ top: body.scrollHeight, behavior: 'instant' }));
      await expect(details.getByText('来源')).toBeInViewport();
    }
    await expect(details.getByText('来源')).toBeVisible();
    const title = page.getByRole('heading', { name: '已有的飞书机器人', exact: true });
    await expect(title).toBeVisible();
    await expect(actions.getByRole('button')).toHaveText(['移除', '保存连接']);
    await scrollBody.evaluate((body) => body.scrollTo({ top: 0, behavior: 'instant' }));

    const [first, last] = await actions.getByRole('button').evaluateAll((buttons) =>
      buttons.map((item) => {
        const { x, right, y, height } = item.getBoundingClientRect();
        return { x, right, centerY: y + height / 2 };
      }),
    );
    const bar = await actions.boundingBox();
    assert.ok(bar);
    expect(first.right).toBeLessThanOrEqual(last.x);
    expect(first.centerY).toBeCloseTo(last.centerY, 0);
    expect(first.x - bar.x).toBeLessThan(24);
    expect(bar.x + bar.width - last.right).toBeLessThan(24);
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

    await expectHostDetailsReachable();

    await button('移除').click();
    await expect(actions.getByRole('button')).toHaveText(['取消移除', '确认移除']);
    await button('取消移除').click();
    await expect(button('移除')).toBeVisible();
    await button('移除').click();
    await button('确认移除').click();
    await expect(page.getByLabel('连接名称', { exact: true })).toHaveCount(0);
    await expect(details.getByText('来源')).toBeVisible();

    await button('新建连接').click();
    await expect(actions.getByRole('button')).toHaveCount(2);
    await expect(button('移除')).toHaveCount(0);
    await expect(button('保存连接')).toBeInViewport();
    await expect(page.getByRole('heading', { name: '新建机器人连接' })).toBeVisible();
    await expectHostDetailsReachable();
    await actions.getByRole('button', { name: '取消', exact: true }).click();
    await expect(button('新建连接')).toBeVisible();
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
    await expect(picker(page, '处理提示')).toHaveText('在原消息上回应表情');
    await expect(picker(page, '回应表情')).toHaveText('⌨️ 打字');
    const attachmentSwitch = field('接收图片和文件');
    await expect(attachmentSwitch).toBeChecked();
    await attachmentSwitch.uncheck();
    const completion = field('完成后添加 DONE 表情');
    await expect(completion).toBeVisible();
    await expect(completion).toBeChecked();
    await expectPickerOptions(page, '回应表情', ['⌨️ 打字', '👌 OK', '🤔 思考']);
    const cleanup = field('完成后撤下开始回执');
    await expect(cleanup).toBeChecked();
    await cleanup.uncheck();
    for (const [mode, label] of [
      ['text', '发送文字提示'],
      ['off', '关闭提示'],
      ['reaction', '在原消息上回应表情'],
    ]) {
      await chooseFromPicker(page, '处理提示', label);
      if (mode === 'reaction') {
        await chooseFromPicker(page, '回应表情', '🤔 思考');
      } else {
        await expect(picker(page, '回应表情')).toHaveCount(0);
      }
      await button('保存连接').click();
      await expect(button('保存连接')).toBeDisabled();
      await expect(picker(page, '处理提示')).toHaveText(label);
      await expect(completion).toBeChecked();
      await expect(attachmentSwitch).not.toBeChecked();
      if (mode === 'off') await expect(cleanup).toHaveCount(0);
      else await expect(cleanup).not.toBeChecked();
    }
    await expect(picker(page, '回应表情')).toHaveText('🤔 思考');
    await completion.uncheck();
    await button('保存连接').click();
    await expect(button('保存连接')).toBeDisabled();
    await expect(completion).not.toBeChecked();
    await expect(picker(page, '回应表情')).toHaveText('🤔 思考');
    await button('新建连接').click();
    for (const channel of ['dingtalk', 'discord', 'telegram']) {
      await field('渠道').selectOption(channel);
      await expect(picker(page, '处理提示')).toHaveCount(0);
      await expect(picker(page, '回应表情')).toHaveCount(0);
      await expect(completion).toHaveCount(0);
      await expect(field('更新进度消息')).toBeChecked();
      await expect(picker(page, '最终答复位置')).toHaveText('在进度消息中显示');
      await expect(picker(page, '进度详细程度')).toHaveText('阶段和工具');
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
    const receipt = picker(page, '处理提示');
    const reaction = '在原消息上回应表情';
    const text = '发送文字提示';
    const paused = '文字提示已暂停（需开启「更新进度消息」）';
    const off = '关闭提示';

    await chooseFromPicker(page, '处理提示', text);
    await progress.uncheck();
    await expect(receipt).toHaveText(paused);
    await expectPickerOptions(page, '处理提示', [reaction, paused, off]);
    await button('保存连接').click();
    await expect(button('保存连接')).toBeDisabled();
    await expect(receipt).toHaveText(paused);
    await progress.check();
    await expect(receipt).toHaveText(text);
    await expectPickerOptions(page, '处理提示', [reaction, text, off]);

    await progress.uncheck();
    await chooseFromPicker(page, '处理提示', reaction);
    await expect(picker(page, '回应表情')).toBeVisible();
    await expectPickerOptions(page, '处理提示', [reaction, off]);
    await progress.check();
    await expect(receipt).toHaveText(reaction);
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
    await expect(field('接收图片和文件')).toBeChecked();
    await field('接收图片和文件').uncheck();
    await field('启用连接').uncheck();
    await field('进度卡片模板 ID').fill(' card-example ');
    await chooseFromPicker(page, '最终答复位置', '另发一条回复');
    const detail = picker(page, '进度详细程度');
    await expect(detail).toHaveText('阶段和工具');
    await chooseFromPicker(page, '进度详细程度', '仅阶段');
    await expect(detail).toHaveText('仅阶段');
    await field('更新进度消息').uncheck();
    for (const label of ['最终答复位置', '进度详细程度', '进度卡片模板 ID']) {
      await expect(field(label)).toHaveCount(0);
    }
    await button('保存连接').click();
    await expect(page.getByRole('heading', { name: '钉钉模板测试', exact: true })).toBeVisible();
    await expect(field('接收图片和文件')).not.toBeChecked();
    await expect(button('生成配对码')).toBeDisabled();
    await expect(field('更新进度消息')).not.toBeChecked();
    await expect(field('最终答复位置')).toHaveCount(0);
    await field('更新进度消息').check();
    await expect(picker(page, '最终答复位置')).toHaveText('另发一条回复');
    await expect(detail).toHaveText('仅阶段');
    await expect(field('进度卡片模板 ID')).toHaveValue('card-example');
    await field('进度卡片模板 ID').fill('');
    await button('保存连接').click();
    await expect(button('保存连接')).toBeDisabled();
    await expect(field('更新进度消息')).toBeChecked();
    await expect(field('进度卡片模板 ID')).toHaveValue('');
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('a group rule can only be applied after a valid change', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'legacy-feishu');
    const groups = page.getByRole('region', { name: '已启用的群' });
    const rule = page.getByRole('region', { name: '编辑群规则' });
    const apply = rule.getByRole('button', { name: '应用规则', exact: true });
    await groups.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(apply).toBeDisabled({ timeout: 2000 });
    const members = rule.getByRole('textbox', { name: '允许调用的成员 ID', exact: true });
    await members.fill('ou_saved, ou_new');
    await expect(apply).toBeEnabled();
    await members.fill('  ou_saved  ');
    await expect(apply).toBeDisabled();
    await rule.getByRole('button', { name: '取消', exact: true }).click();
    await groups.getByRole('button', { name: '添加群', exact: true }).click();
    await expect(apply).toBeDisabled();
    await rule.getByRole('textbox', { name: '群 ID', exact: true }).fill('oc_new');
    await expect(apply).toBeEnabled();
  } finally {
    await browser.close();
  }
});

test('group rule actions share a right-aligned footer on narrow screens', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'legacy-feishu');
    await page.setViewportSize({ width: 360, height: 640 });
    const groups = page.getByRole('region', { name: '已启用的群' });
    const rule = page.getByRole('region', { name: '编辑群规则' });
    const actions = rule.getByRole('group', { name: '规则操作', exact: true });
    const buttons = actions.getByRole('button');

    await groups.getByRole('button', { name: '编辑', exact: true }).click();
    await expect(buttons).toHaveText(['移除规则', '取消', '应用规则']);
    const [section, footer, remove, cancel, apply] = await Promise.all([
      rule.boundingBox(),
      actions.boundingBox(),
      ...['移除规则', '取消', '应用规则'].map((name) =>
        actions.getByRole('button', { name, exact: true }).boundingBox()),
    ]);
    assert.ok(section && footer && remove && cancel && apply);
    expect(remove.y + remove.height / 2).toBeCloseTo(cancel.y + cancel.height / 2, 0);
    expect(cancel.y + cancel.height / 2).toBeCloseTo(apply.y + apply.height / 2, 0);
    expect(remove.x + remove.width).toBeLessThan(cancel.x);
    expect(cancel.x + cancel.width).toBeLessThan(apply.x);
    expect(apply.x + apply.width).toBeLessThanOrEqual(section.x + section.width);
    expect(section.x + section.width - apply.x - apply.width).toBeLessThanOrEqual(24);
    expect(footer.y + footer.height).toBeCloseTo(section.y + section.height, 0);

    await actions.getByRole('button', { name: '取消', exact: true }).click();
    await groups.getByRole('button', { name: '添加群', exact: true }).click();
    await expect(buttons).toHaveText(['取消', '应用规则']);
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
    await expect(groups.getByText('白名单 · 已列入 1 人', { exact: false })).toBeVisible();
    await editGroup();
    await expect(field('群授权模式')).toHaveValue('allowlist');
    await expect(field('允许调用的成员 ID')).toHaveValue('ou_saved');
    await expect(page.getByText(/仅连接所有者和名单内成员可在本群 @ 机器人/)).toBeVisible();
    await field('群授权模式').selectOption('blocklist');
    await expect(field('禁止调用的成员 ID')).toHaveValue('ou_saved');
    await chooseFromPicker(page, '从近期发送者中添加到黑名单', 'ou_test');
    await expect(field('禁止调用的成员 ID')).toHaveValue('ou_saved, ou_test');
    await expect(page.getByText(/名单内成员（包括连接所有者）不能在本群调用/)).toBeVisible();
    await field('群授权模式').selectOption('allowlist');
    await expect(field('允许调用的成员 ID')).toHaveValue('ou_saved, ou_test');
    await field('群授权模式').selectOption('blocklist');
    await button('应用规则').click();
    await button('保存连接').click();
    await expect(button('保存连接')).toBeDisabled();
    await expect(groups.getByText('黑名单 · 已禁止 2 人', { exact: false })).toBeVisible();
    await editGroup();
    await expect(field('群授权模式')).toHaveValue('blocklist');
    await expect(field('禁止调用的成员 ID')).toHaveValue('ou_saved, ou_test');
    await field('禁止调用的成员 ID').fill('');
    await button('应用规则').click();
    await button('保存连接').click();
    await expect(button('保存连接')).toBeDisabled();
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
    const destinations = page.getByRole('region', { name: '默认消息去向' });
    await expect(destinations.getByText(warning, { exact: false })).toBeVisible();
    await button('新建连接').click();
    await expect(destinations.getByText(warning, { exact: false })).toHaveCount(0);
  } finally {
    await browser.close();
  }
});

test('enabled groups display names with ID fallback and keep manually configured groups out of recent mentions', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'group-names');
    const groups = page.getByRole('region', { name: '已启用的群' });
    await expect(groups.getByText('测试群', { exact: false })).toBeVisible();
    await expect(groups.getByText('手动配置的群', { exact: false })).toBeVisible();
    await expect(groups.getByText('oc_denied', { exact: false })).toBeVisible();
    await expect(groups.getByText('oc_manual', { exact: false })).toHaveCount(0);

    await groups.getByRole('button', { name: '添加群', exact: true }).click();
    const recent = page.getByRole('combobox', { name: '选择最近的群', exact: true });
    await recent.click();
    const options = page.getByRole('listbox', { name: '选择最近的群', exact: true });
    await expect(options.getByRole('option', { name: '测试群', exact: true })).toBeVisible();
    await expect(options.getByRole('option', { name: '手动配置的群', exact: true })).toHaveCount(0);
    await expect(options.getByRole('option', { name: 'oc_denied', exact: true })).toHaveCount(0);
  } finally {
    await browser.close();
  }
});

test('create bot is available only in new and copied drafts', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'copy-connections', 'zh-CN', { surface: 'workspace' });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const create = button('创建新机器人');
    await expect(create).toHaveCount(0);
    await button('复制 项目答疑').click();
    await expect(create).toBeVisible();
    await button('保存连接').click();
    await expect(create).toHaveCount(0);
    await button('新建连接').click();
    await expect(create).toBeVisible();
  } finally {
    await browser.close();
  }
});

test('create bot opens the selected platform and preserves existing draft tokens', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser);
    page.setDefaultTimeout(3000);
    await page.getByRole('button', { name: '新建连接', exact: true }).click();
    const dialog = page.getByRole('dialog');
    for (const [channel, url] of [
      ['discord', 'https://discord.com/developers/applications'],
      ['dingtalk', 'https://open-dev.dingtalk.com/'],
      ['telegram', 'https://t.me/BotFather'],
    ]) {
      await page.getByLabel('渠道', { exact: true }).selectOption(channel);
      const field = page.getByLabel(channel === 'dingtalk' ? 'Client Secret' : 'Bot Token');
      await field.fill('keep-me');
      await page.getByRole('button', { name: '创建新机器人' }).click();
      await dialog.getByRole('button', { name: '继续创建' }).click();
      await dialog.getByRole('button', { name: '前往创建' }).click();
      await expect(page.locator('#root')).toHaveAttribute('data-external-url', url);
      await expect(dialog.getByRole('img')).toHaveCount(channel === 'telegram' ? 1 : 0);
      await page.keyboard.press('Escape');
      await expect(field).toHaveValue('keep-me');
    }
  } finally {
    await browser.close();
  }
});

test('create bot retries expired Feishu codes and fills only the active draft without saving', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser);
    page.setDefaultTimeout(3000);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const root = page.locator('#root');
    const dialog = page.getByRole('dialog');
    await button('新建连接').click();
    await page.getByLabel('连接名称', { exact: true }).fill('研发');
    await page.getByLabel('App ID').fill('old');
    await button('创建新机器人').click();
    await button('继续创建').click();
    await expect(dialog.getByRole('img')).toBeVisible();
    await button('前往创建').click();
    await expect(root).toHaveAttribute('data-external-url', 'https://accounts.feishu.cn/test');
    await root.dispatchEvent('expired_token');
    await expect(dialog).toContainText('已过期');
    await expect(page.getByLabel('App ID')).toHaveValue('old');
    await button('重试').click();
    await expect(dialog.getByRole('img')).toBeVisible();
    await root.dispatchEvent('late-result');
    await expect(dialog.getByRole('img')).toBeVisible();
    await root.dispatchEvent('poll-failed');
    await expect(dialog).toContainText('未能取得机器人凭据');
    await button('重试').click();
    await expect(dialog.getByRole('img')).toBeVisible();
    await page.keyboard.press('Escape');
    await root.dispatchEvent('late-result');
    await expect(page.getByLabel('App ID')).toHaveValue('old');
    await button('创建新机器人').click();
    await button('继续创建').click();
    await expect(dialog.getByRole('img')).toBeVisible();
    await root.dispatchEvent('authorize');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel('App ID')).toHaveValue('cli_new');
    await expect(page.getByLabel('App Secret')).toHaveValue('synthetic');
    await expect(root).not.toHaveAttribute('data-rpc-mutations');
    await expect(root).toHaveAttribute('data-preset', '研发');
    await button('保存连接').click();
    await expect(root).toHaveAttribute('data-rpc-mutations', 'save');
    await expect(page.getByRole('group', { name: '凭据已配置' })).toBeVisible();
    await expect(page.getByLabel('App Secret')).toHaveValue('');
    await expect(button('创建新机器人')).toHaveCount(0);
    assert.deepEqual(await page.pageErrors(), []);
  } finally {
    await browser.close();
  }
});

test('create bot ignores delayed credentials after switching from a new draft to a copy', async () => {
  const browser = await chromium.launch();
  try {
    const page = await openSettings(browser, 'copy-connections', 'zh-CN', { surface: 'workspace' });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('新建连接').click();
    await button('创建新机器人').click();
    await expect(page.getByRole('dialog').getByRole('img')).toBeVisible();
    await page.keyboard.press('Escape');
    await button('复制 项目答疑').click();
    await button('创建新机器人').click();
    await expect(page.getByRole('dialog').getByRole('img')).toBeVisible();
    await page.locator('#root').dispatchEvent('late-result');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByLabel('App ID')).toHaveValue('');
    await expect(page.getByLabel('App Secret')).toHaveValue('');
  } finally {
    await browser.close();
  }
});
