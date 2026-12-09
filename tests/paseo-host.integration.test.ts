import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { PaseoHost } from '../server/paseo.ts';
import { ArchivedProjectWorkspaceError, RouteReviewError } from '../server/errors.ts';
import type { Route } from '../shared/model.ts';

const exec = promisify(execFile);

test(
  '独立 daemon 无界面时创建及续用三种目标，重启后从原回合恢复结果',
  {
    skip: !process.env.PASEO_CHANNEL_TEST_CLI,
    timeout: 180_000,
  },
  async (t) => {
    const tmp = await realpath(await mkdtemp(join(tmpdir(), 'paseo-channel-host-')));
    const home = join(tmp, 'home');
    const folder = join(tmp, 'folder');
    const repo = join(tmp, 'repo');
    for (const directory of [home, folder, repo]) await mkdir(directory);
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith('PASEO_')),
    );
    const cli = async (...args: string[]) =>
      (
        await exec(process.env.PASEO_CHANNEL_TEST_CLI!, [...args, '--home', home, '--json'], {
          env: { ...env, PASEO_HOME: home },
          timeout: 45_000,
        })
      ).stdout;
    const stop = () => cli('daemon', 'stop', '--timeout', '8', '--force');
    const start = () => cli('daemon', 'start', '--timeout', '30');
    const host = new PaseoHost({ home });
    t.after(async () => {
      await host.close();
      if (
        await readFile(join(home, 'paseo.pid')).then(
          () => true,
          () => false,
        )
      )
        await stop();
      await rm(tmp, { recursive: true, force: true });
    });
    await writeFile(
      join(home, 'config.json'),
      JSON.stringify({
        daemon: {
          listen: '127.0.0.1:0',
          relay: { enabled: false },
          agentProfiles: [{ id: 'test-profile', name: 'Test agent', provider: 'codex' }],
        },
        features: { webUi: { enabled: false } },
      }),
    );
    await exec('git', ['init', '-q', '-b', 'main', repo]);
    await exec('git', [
      '-C',
      repo,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@localhost',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'fixture',
    ]);
    await start();
    const project = JSON.parse(await cli('project', 'create', folder));
    const gitProject = JSON.parse(await cli('project', 'create', repo));
    const catalog = await host.catalog();
    assert.ok(catalog.projects.some((p) => p.id === project.projectId && !p.git));
    assert.ok(catalog.profiles.some((p) => p.id === 'test-profile' && p.summary.includes('codex')));
    assert.deepEqual(await host.branches(gitProject.projectId), ['main']);
    const launch = { kind: 'profile', profileId: 'test-profile' } as const;
    const route: Route = { kind: 'project', projectId: project.projectId, launch };
    const key = randomUUID();
    const binding = await host.resolve(route, '测试机器人 · 私聊', key);
    assert.deepEqual(await host.resolve(route, '测试机器人 · 私聊', key), binding);
    // A crash may leave the daemon agent durable before the plugin saves the binding.
    const changed: Route = { ...route, launch: { kind: 'profile', profileId: 'deleted-profile' } };
    assert.deepEqual(await host.resolve(changed, '群已改名', key), binding);
    const fresh = await host.resolve(route, '测试机器人 · 另一个会话', randomUUID());
    assert.notEqual(fresh.workspaceId, binding.workspaceId);
    assert.notEqual(fresh.agentId, binding.agentId);
    const options = await host.options('codex', binding.workspaceId);
    const model = options.models.find((row) => row.thinking.length) ?? options.models[0]!;
    const inWorkspace = await host.resolve(
      {
        kind: 'workspace',
        workspaceId: binding.workspaceId,
        launch: {
          kind: 'provider',
          provider: 'codex',
          model: model.id,
          thinking: model.thinking[0]?.id,
          mode: options.modes[0]?.id,
        },
      },
      '同工作区内的独立会话',
      randomUUID(),
    );
    assert.equal(inWorkspace.workspaceId, binding.workspaceId);
    assert.notEqual(inWorkspace.agentId, binding.agentId);
    const worktree = await host.resolve(
      { kind: 'project', projectId: gitProject.projectId, baseBranch: 'main', launch },
      '独立分支',
      randomUUID(),
    );
    const workspaces = JSON.parse(await cli('workspace', 'ls')) as {
      workspaceId: string;
      cwd: string;
    }[];
    const worktreeRow = workspaces.find((row) => row.workspaceId === worktree.workspaceId)!;
    const checkout = worktreeRow.cwd;
    assert.ok(checkout && checkout !== repo);
    const branch = (await exec('git', ['-C', checkout, 'branch', '--show-current'])).stdout.trim();
    assert.match(branch, /^im\//);
    assert.equal(
      (await exec('git', ['-C', checkout, 'rev-parse', 'HEAD'])).stdout,
      (await exec('git', ['-C', repo, 'rev-parse', 'main'])).stdout,
    );
    const firstId = randomUUID();
    const prompt = '只回复这段固定测试文本：CHANNEL-COLD-42。不要调用工具。';
    const answer = await host.run(binding.agentId, firstId, prompt, false);
    assert.match(answer.text, /CHANNEL-COLD-42/);
    await stop();
    await start();
    assert.deepEqual(await host.resolve(route, '不应新建', key, binding), binding);
    assert.deepEqual(
      await host.resolve({ kind: 'agent', agentId: binding.agentId, share: false }, '', randomUUID()),
      binding,
    );
    assert.deepEqual(
      await host.run(binding.agentId, firstId, prompt, true, { turnId: answer.turnId }),
      answer,
    );
    const follow = await host.run(
      binding.agentId,
      randomUUID(),
      '只回复刚才那段固定测试文本。不要调用工具。',
      false,
    );
    assert.match(follow.text, /CHANNEL-COLD-42/);
    await cli('workspace', 'archive', binding.workspaceId);
    await assert.rejects(host.resolve(route, '已归档', key, binding), ArchivedProjectWorkspaceError);
    await assert.rejects(
      host.resolve({ kind: 'workspace', workspaceId: binding.workspaceId, launch }, '已归档', key, binding),
      RouteReviewError,
    );
    const rebuiltKey = randomUUID();
    const rebuilt = await host.resolve(route, '重建后的工作区', rebuiltKey);
    assert.notEqual(rebuilt.workspaceId, binding.workspaceId);
    assert.notEqual(rebuilt.agentId, binding.agentId);
    assert.deepEqual(await host.resolve(route, '重试重建', rebuiltKey), rebuilt);
  },
);
