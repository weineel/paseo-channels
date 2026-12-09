import assert from 'node:assert/strict';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PaseoHost } from '../server/paseo.ts';
import { ActionError, ArchivedProjectWorkspaceError, CanceledTurnError, RouteReviewError } from '../server/errors.ts';
import type { Route } from '../shared/model.ts';

test('回复一个已完成的 IM 消息时只取该回合的最终答复', async () => {
  const page = {
    entries: [
      { turnId: 'first', item: { type: 'user_message', clientMessageId: 'im-1', text: 'test' } },
      { turnId: 'first', item: { type: 'assistant_message', text: '给 A 的结果' } },
      { turnId: 'second', item: { type: 'user_message', clientMessageId: 'im-2' } },
      { turnId: 'second', item: { type: 'assistant_message', text: '给 B 的结果' } },
    ],
    hasOlder: false,
    agent: { status: 'idle' },
  };
  const api = { agents: { ref: () => ({ timeline: { refetch: async () => page } }) } };
  const host = new PaseoHost({ api: api as never });
  assert.deepEqual(await host.run('agent', 'im-1', 'test', true), {
    text: '给 A 的结果',
    turnId: 'first',
  });
});

test('恢复原回合时只在能确认结果时投递，重试活动和后续回合的错误独立判断', async () => {
  const user = { turnId: 'owned', item: { type: 'user_message', clientMessageId: 'm', text: '请求' } };
  const progress = { turnId: 'owned', item: { type: 'assistant_message', text: '进行中' } };
  const retry = { turnId: 'owned', item: { type: 'error', message: 'Provider retry (attempt 1)' } };
  const warning = {
    turnId: 'owned',
    item: { type: 'notification', level: 'warning', message: 'warning' },
  };
  const final = { turnId: 'owned', item: { type: 'assistant_message', text: '最终答复' } };
  const next = {
    turnId: 'next',
    item: { type: 'user_message', clientMessageId: 'n', text: '另一请求' },
  };
  const systemError = { item: { type: 'assistant_message', text: '[System Error] provider failed' } };
  const nextRunning = { status: 'running', activeTurn: { turnId: 'next' } };
  const run = (entries: unknown[], agent: object = nextRunning) => {
    const api = {
      agents: {
        ref: () => ({ timeline: { refetch: async () => ({ entries, agent, hasOlder: false }) } }),
      },
    };
    return new PaseoHost({ api: api as never }).run('agent', 'm', '请求', true, { turnId: 'owned' });
  };
  const unconfirmed = (error: unknown) => error instanceof ActionError && error.turnId === 'owned';
  await assert.rejects(run([user, progress, retry, next]), unconfirmed);
  await assert.rejects(run([user, progress, systemError, next]), unconfirmed);
  const reply = { text: '最终答复', turnId: 'owned' };
  assert.deepEqual(await run([user, progress, retry, final, next]), reply);
  assert.deepEqual(await run([user, final, warning, next]), reply);
  assert.deepEqual(
    await run([user, { ...final, turnMetrics: [{ label: 'model', value: 'gpt' }] }, retry, next]),
    reply,
  );
  await assert.rejects(
    run([user, { ...final, turnMetrics: [{ label: 'model', value: 'gpt' }] }, systemError, next]),
    unconfirmed,
  );
  assert.deepEqual(await run([user, final, next, systemError], { status: 'error' }), reply);
});

test('宿主合并外部消息时不把混合答复送给某个群', async () => {
  const page = {
    hasOlder: false,
    agent: { status: 'idle' },
    entries: [
      { turnId: 'turn', item: { type: 'user_message', clientMessageId: 'im-1', text: 'mixed source' } },
      { turnId: 'turn', item: { type: 'assistant_message', text: '来自两个群的内容' } },
    ],
  };
  const api = { agents: { ref: () => ({ timeline: { refetch: async () => page } }) } };
  let updates = 0;
  await assert.rejects(
    new PaseoHost({ api: api as never }).run('agent', 'im-1', '请求 A', true, {
      onProgress: async () => { updates++; },
    }),
    /归属|合并/,
  );
  assert.equal(updates, 0);
});

test('工具进度按本轮调用 ID 归并，最终快照更新状态，只显示工具名称或分类', async () => {
  let reads = 0;
  function tool(turnId: string, callId: string, name: string, type: string, status: string) {
    return { turnId, item: { type: 'tool_call', callId, name, status,
      detail: { type, label: '私有标签', input: '私有参数', output: '私有结果' }, error: '私有错误' } };
  }
  const timeline = {
    refetch: async () => {
      const done = ++reads > 1;
      return {
        agent: done ? { status: 'idle' } : { status: 'running', activeTurn: { turnId: 'owned' } },
        entries: [
          { turnId: 'owned', item: { type: 'user_message', clientMessageId: 'm', text: '请求' } },
          { turnId: 'owned', item: { type: 'reasoning', text: '模型推理' } },
          tool('foreign', 'a', 'SecretOtherTool', 'unknown', 'running'),
          tool('owned', 'a', 'cat /private/path', 'read', 'running'),
          tool('owned', 'b', 'my_lookup', 'unknown', 'canceled'),
          tool('owned', 'c', '/private/path', 'plain_text', 'failed'),
          ...(done ? [
            tool('owned', 'a', 'cat /private/path', 'read', 'completed'),
            { turnId: 'owned', item: { type: 'assistant_message', text: '最终答案' } },
          ] : []),
        ],
      };
    },
  };
  const host = new PaseoHost({ api: { agents: { ref: () => ({ timeline }) } } as never });
  const progress: unknown[] = [];
  const result = await host.run('agent', 'm', '请求', true, {
    onProgress: async (...args) => { progress.push(args); },
  });
  assert.deepEqual(result, { text: '最终答案', turnId: 'owned' });
  assert.deepEqual(progress, [
    ['执行中', '读取文件 · 执行中\nmy_lookup · 已取消\n工具 · 失败'],
    [undefined, '读取文件 · 已完成\nmy_lookup · 已取消\n工具 · 失败'],
  ]);
});

test('仅匹配 agent 和回合的实时或持久取消标记可以终止请求，取消优先于残留助手文本', async () => {
  for (const canceledBy of ['live', 'stored', 'foreign']) {
    let released = false;
    const timeline = {
      subscribe(listener: (value: object) => void) {
        const source = canceledBy === 'live' ? 'agent' : 'foreign-agent';
        listener({ agentId: source, event: { type: 'turn_canceled', turnId: 'owned' } });
        listener({ agentId: 'agent', event: { type: 'turn_canceled', turnId: 'foreign' } });
        return { ready: Promise.resolve(), release: async () => { released = true; } };
      },
      refetch: async () => ({
        agent: { status: 'idle' },
        entries: [
          { turnId: 'owned', item: { type: 'user_message', clientMessageId: 'm', text: '请求' } },
          { turnId: 'owned', item: { type: 'assistant_message', text: '助手文本' } },
        ],
      }),
    };
    const host = new PaseoHost({
      api: { agents: { ref: () => ({ timeline }) } } as never,
      wasCanceled: (agent, turn) => canceledBy === 'stored' && agent === 'agent' && turn === 'owned',
    });
    const result = host.run('agent', 'm', '请求', true);
    if (canceledBy === 'foreign') {
      assert.deepEqual(await result, { text: '助手文本', turnId: 'owned' });
    } else {
      await assert.rejects(result, (error) => error instanceof CanceledTurnError && error.turnId === 'owned');
    }
    assert.equal(released, true);
  }
});

test('宿主仍运行其他回合时等待归属；本轮快速完成时只同步终态', async () => {
  let reads = 0;
  let sends = 0;
  const api = {
    agents: {
      ref: () => ({
        send: async () => {
          sends++;
        },
        timeline: {
          refetch: async () => {
            reads++;
            const done = reads > 1;
            return {
              hasOlder: false,
              agent: done ? { status: 'idle' } : { status: 'running', activeTurn: { turnId: 'other' } },
              entries: [
                {
                  turnId: done ? 't' : undefined,
                  item: { type: 'user_message', clientMessageId: 'm', text: 'ping' },
                },
                ...(done ? [{ turnId: 't', item: { type: 'assistant_message', text: 'pong' } }] : []),
              ],
            };
          },
        },
      }),
    },
  };
  const host = new PaseoHost({ api: api as never });
  const progress: unknown[] = [];
  assert.deepEqual(await host.run('a', 'm', 'ping', true, {
    onProgress: async (...args) => { progress.push([reads, ...args]); },
  }), { text: 'pong', turnId: 't' });
  assert.equal(sends, 0);
  assert.deepEqual(progress, [[2, undefined, '']]);
});

test('归档绑定给出用户可见的重选去向提示，网络异常保持为可重试故障', async () => {
  const archived = {
    agents: { ref: () => ({ refresh: async () => ({ agent: { archivedAt: '2026-01-01' } }) }) },
  };
  const route = { kind: 'agent', agentId: 'a', share: false } as const;
  await assert.rejects(
    new PaseoHost({ api: archived as never }).resolve(route, '', 'k'),
    (error: unknown) => error instanceof RouteReviewError && error.publicMessage.includes('重新选择'),
  );
  const missingWorkspace = {
    agents: { ref: () => ({ refresh: async () => ({ agent: { workspaceId: 'gone' } }) }) },
    workspaces: { ref: () => ({ refresh: async () => null }) },
  };
  await assert.rejects(
    new PaseoHost({ api: missingWorkspace as never }).resolve(route, '', 'k', {
      workspaceId: 'gone',
      agentId: 'a',
    }),
    RouteReviewError,
  );
  const disconnected = {
    agents: {
      ref: () => ({
        refresh: async () => {
          throw new Error('connection closed');
        },
      }),
    },
  };
  await assert.rejects(
    new PaseoHost({ api: disconnected as never }).resolve(route, '', 'k'),
    (error: unknown) => error instanceof Error && !(error instanceof ActionError),
  );
});

test('项目模式可重新绑定宿主确认已归档的工作区', async () => {
  const route = {
    kind: 'project',
    projectId: 'p',
    launch: { kind: 'profile', profileId: 'profile' },
  } as const;
  const previous = { workspaceId: 'original', agentId: 'a' };
  const options = {
    api: {
      agents: { ref: () => ({ refresh: async () => ({ agent: { archivedAt: 'archived' } }) }) },
      workspaces: { ref: (id: string) => ({ id, refresh: async () => null }) },
    } as never,
    inspectWorkspaceRecovery: async (workspaceId: string) => ({
      kind: 'recoverable' as const,
      workspaceId,
      workspaceName: '旧区',
      action: 'unarchive',
      branch: null,
    }),
  };
  const host = new PaseoHost(options);
  await assert.rejects(host.resolve(route, '工作区', 'key', previous), ArchivedProjectWorkspaceError);
});

test('项目模式分别处理归档进行中、宿主掉线、工作区已删除和仅 agent 已归档', async () => {
  const route = {
    kind: 'project',
    projectId: 'p',
    launch: { kind: 'profile', profileId: 'profile' },
  } as const;
  const previous = { workspaceId: 'original', agentId: 'a' };
  const open = { workspaceDirectory: '/tmp' };
  const offline = new Error('temporary disconnect');
  const status = [
    { name: '正在归档', workspace: { ...open, archivingAt: 'pending' } },
    { name: '宿主掉线', workspace: null, offline },
    { name: '工作区已删除', workspace: null, review: true },
    { name: '仅 agent 已归档', workspace: open, review: true },
  ];
  for (const fixture of status) {
    const host = new PaseoHost({
      api: {
        agents: { ref: () => ({ refresh: async () => ({ agent: { archivedAt: 'archived' } }) }) },
        workspaces: { ref: (id: string) => ({ id, refresh: async () => fixture.workspace }) },
      } as never,
      inspectWorkspaceRecovery: async (workspaceId) => {
        if (fixture.offline) throw fixture.offline;
        return { kind: 'unavailable', workspaceId, reason: 'workspace_not_found', message: '已删除' };
      },
    });
    await assert.rejects(host.resolve(route, '工作区', 'key', previous), (error: unknown) => {
      if (fixture.offline) return error === offline;
      if (fixture.review) return error instanceof RouteReviewError;
      return error instanceof Error && !(error instanceof ActionError || error instanceof ArchivedProjectWorkspaceError);
    }, fixture.name);
  }
});

test('宿主创建了项目工作区但尚未保存绑定时，归档后仍可换新绑定', async () => {
  const route = {
    kind: 'project',
    projectId: 'p',
    launch: { kind: 'profile', profileId: 'profile' },
  } as const;
  const host = new PaseoHost({
    api: {
      agents: { ref: () => ({ refresh: async () => null }) },
      workspaces: { ref: (id: string) => ({ id, refresh: async () => null }) },
      projects: { list: async () => ({ projects: [] }) },
    } as never,
    inspectWorkspaceRecovery: async (workspaceId) => ({
      kind: 'unavailable',
      workspaceId,
      reason: 'workspace_directory_missing',
      message: '原目录已移除',
    }),
  });
  await assert.rejects(host.resolve(route, '工作区', 'key'), ArchivedProjectWorkspaceError);
});

test('归档 agent 的恢复时间线已清空时，提示所有者重选并停止重发，无论是否曾保存回合号', async () => {
  let sends = 0;
  const api = {
    agents: {
      ref: () => ({
        send: async () => { sends++; },
        timeline: {
          refetch: async () => ({ entries: [], hasOlder: false, agent: { archivedAt: 'archived' } }),
        },
      }),
    },
  };
  const host = new PaseoHost({ api: api as never });
  for (const turnId of [undefined, 'saved']) {
    await assert.rejects(
      host.run('a', 'm', '请求', true, { turnId }),
      (err: unknown) => err instanceof RouteReviewError && err.turnId === turnId,
    );
  }
  assert.equal(sends, 0);
});

test('当前 IM 回合等待审批时给出 Paseo 提示，审批结束后继续原回合', async () => {
  let approved = false;
  const api = {
    agents: {
      ref: () => ({
        timeline: {
          refetch: async () => ({
            hasOlder: false,
            agent: approved
              ? { status: 'idle' }
              : {
                  status: 'running',
                  activeTurn: { turnId: 'owned' },
                  pendingPermissions: [{ id: 'p' }],
                },
            entries: [
              { turnId: 'owned', item: { type: 'user_message', clientMessageId: 'm', text: '继续' } },
              ...(approved
                ? [{ turnId: 'owned', item: { type: 'assistant_message', text: '完成' } }]
                : []),
            ],
          }),
        },
      }),
    },
  };
  const host = new PaseoHost({ api: api as never });
  const stages: (string | undefined)[] = [];
  const run = () => host.run('a', 'm', '继续', true, {
    onProgress: async (stage) => { stages.push(stage); },
  });
  assert.ok((await run()).permission);
  approved = true;
  assert.deepEqual(await run(), { text: '完成', turnId: 'owned' });
  assert.deepEqual(stages, ['等待批准', undefined]);
});

test('已保存回合在时间线中缺失或发生归属冲突时，保留原回合并停止重发', async () => {
  let sends = 0;
  for (const observed of [undefined, 'different-turn']) {
    const entries = observed
      ? [
          { turnId: observed, item: { type: 'user_message', clientMessageId: 'm', text: '请求' } },
          { turnId: observed, item: { type: 'assistant_message', text: '其他回合的答复' } },
        ]
      : [];
    const api = {
      agents: {
        ref: () => ({
          send: async () => {
            sends++;
          },
          timeline: { refetch: async () => ({ entries, agent: { status: 'idle' }, hasOlder: false }) },
        }),
      },
    };
    const host = new PaseoHost({ api: api as never });
    await assert.rejects(
      host.run('a', 'm', '请求', true, { turnId: 'original' }),
      (reason: unknown) => reason instanceof ActionError && reason.turnId === 'original',
    );
  }
  assert.equal(sends, 0);
});

test('运行中的回合先记录 ID，宿主稍后报错时仍能关联原回合', async () => {
  const saved: string[] = [];
  let reads = 0;
  const api = {
    agents: {
      ref: () => ({
        timeline: {
          refetch: async () => {
            if (reads > 0) assert.deepEqual(saved, ['owned']);
            return {
              agent: { status: reads++ === 0 ? 'running' : 'error' },
              entries: [
                { turnId: 'owned', item: { type: 'user_message', clientMessageId: 'm', text: '请求' } },
              ],
              hasOlder: false,
            };
          },
        },
      }),
    },
  };
  const host = new PaseoHost({ api: api as never });
  await assert.rejects(
    host.run('a', 'm', '请求', true, { onTurnKnown: (id) => saved.push(id) }),
    (reason: unknown) => reason instanceof ActionError && reason.turnId === 'owned',
  );
  assert.deepEqual(saved, ['owned']);
});

test('核对恢复历史期间关闭宿主，或派发授权已失效时，不会发起新的回合', async () => {
  let sends = 0;
  for (const closeHost of [true, false]) {
    const api = {
      agents: {
        ref: () => ({
          send: async () => {
            sends++;
          },
          timeline: {
            refetch: async () => {
              if (closeHost) await host.close();
              return { entries: [], agent: { status: 'idle' }, hasOlder: false };
            },
          },
        }),
      },
    };
    const host: PaseoHost = new PaseoHost({ api: api as never });
    await assert.rejects(
      host.run('a', 'm', '请求', true, {
        assertCurrent: () => {
          if (!closeHost) throw new ActionError('已停用');
        },
      }),
      (reason: unknown) =>
        reason instanceof Error &&
        (closeHost ? reason.name === 'AbortError' : reason.message === '已停用'),
    );
  }
  assert.equal(sends, 0);
});

test('工作区在绑定后归档时，尚未派发的消息不提交给旧 agent', async () => {
  let sent = false;
  let submitted = false;
  const host = new PaseoHost({
    api: {
      agents: { ref: () => ({ send: async () => {
        sent = true;
        throw new Error('意外提交');
      } }) },
      workspaces: { ref: (id: string) => ({ id, refresh: async () => null }) },
    } as never,
    inspectWorkspaceRecovery: async (workspaceId) => ({
      kind: 'recoverable',
      workspaceId,
      workspaceName: '旧区',
      action: 'unarchive',
      branch: null,
    }),
  });
  const options = {
    projectWorkspaceId: '旧区',
    beforeSubmit: () => { submitted = true; },
  };
  await assert.rejects(host.run('a', 'm', '请求', false, options), ArchivedProjectWorkspaceError);
  assert.equal(submitted, false);
  assert.equal(sent, false);
});

test('工作区与 agent 创建前都校验连接是否仍允许派发', async () => {
  const route: Route = {
    kind: 'project',
    projectId: 'p',
    launch: { kind: 'provider', provider: 'codex', model: 'model' },
  };
  for (const stopAt of ['workspace', 'agent']) {
    const created: string[] = [];
    const api = {
      agents: { ref: () => ({ refresh: async () => undefined }) },
      workspaces: {
        ref: () => ({ refresh: async () => undefined }),
        create: async () => {
          created.push('workspace');
          return {
            agents: {
              create: async () => {
                created.push('agent');
              },
            },
          };
        },
      },
      projects: { list: async () => ({ projects: [{ projectId: 'p', projectRootPath: '/tmp' }] }) },
      providers: {
        listAvailable: async () => ({ providers: [{ provider: 'codex', available: true }] }),
        listModels: async () => ({ models: [{ id: 'model' }] }),
        listModes: async () => ({ modes: [] }),
      },
    };
    const host = new PaseoHost({ api: api as never });
    await assert.rejects(
      host.resolve(route, '工作区', 'key', undefined, () => {
        if (stopAt === 'workspace' || created.includes('workspace')) throw new ActionError('已停用');
      }),
      /已停用/,
    );
    assert.deepEqual(created, stopAt === 'workspace' ? [] : ['workspace']);
  }
});

test('项目工作区无法创建时，失效目录或 Agent profile 会提示检查设置', async () => {
  const route = {
    kind: 'project',
    projectId: 'p',
    launch: { kind: 'profile', profileId: 'missing-profile' },
  } as const;
  for (const [projectRootPath, reason] of [
    [new URL('./paseo.test.ts/missing', import.meta.url).pathname, '项目目录'],
    ['/tmp', 'Agent profile'],
  ]) {
    const host = new PaseoHost({
      api: {
        agents: { ref: () => ({ refresh: async () => undefined }) },
        workspaces: { ref: () => ({ refresh: async () => null }) },
        projects: { list: async () => ({ projects: [{ projectId: 'p', projectRootPath }] }) },
        config: { get: async () => ({ config: { agentProfiles: [] } }) },
      } as never,
    });
    await assert.rejects(host.resolve(route, '工作区', 'key'), (error: unknown) =>
      error instanceof RouteReviewError && error.publicMessage.includes(reason),
    );
  }
});

test('已注册 Git 项目的仓库丢失时，基准分支读取提示检查设置', async (t) => {
  const projectRootPath = await mkdtemp(join(tmpdir(), 'paseo-channel-missing-git-'));
  t.after(() => rmdir(projectRootPath));
  const host = new PaseoHost({
    api: {
      projects: { list: async () => ({ projects: [{ projectId: 'p', projectKind: 'git', projectRootPath }] }) },
    } as never,
  });
  await assert.rejects(host.branches('p'), (error: unknown) =>
    error instanceof RouteReviewError && error.publicMessage.includes('Git 仓库'),
  );
});
