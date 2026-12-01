import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionMode,
} from '@earendil-works/pi-coding-agent';
import install from '../extension.ts';

const taskName = '登录修复';
const defaultCwd = '/work/private-checkouts/pi-tt';
const waiting = /待确认/u;
const prompt = { reason: 'ui_prompt', kind: 'confirm', title: '是否继续？' } as const;

type MockHandler = (event: Record<string, unknown>, ctx: ExtensionContext) => Promise<unknown> | unknown;
type MockCommandHandler = (args: string, ctx: ExtensionCommandContext) => Promise<void> | void;

interface MockFlagDefinition {
  description?: string;
  type: 'boolean' | 'string';
  default?: boolean | string;
}

interface MockCommand {
  description?: string;
  handler: MockCommandHandler;
}

interface NotificationRecord {
  readonly message: string;
  readonly type: 'info' | 'warning' | 'error' | undefined;
}

interface ToolHandle {
  readonly toolName: string;
  readonly toolCallId: string;
  parentToolCallId?: string;
}

interface StartToolOptions {
  readonly parentToolCallId?: string;
}

interface EndToolOptions {
  readonly isError?: boolean;
  readonly durationMs?: number;
}

interface CreateSessionOptions {
  readonly name?: string;
  readonly mode?: ExtensionMode;
  readonly hasUI?: boolean;
  readonly cwd?: string;
  readonly flags?: Readonly<Record<string, boolean | string | undefined>>;
  readonly setTitleImpl?: (title: string, titles: string[]) => void;
}

interface MockSession {
  readonly emit: (type: string, fields?: Record<string, unknown>) => Promise<void>;
  readonly runCommand: (commandName: string, args?: string) => Promise<void>;
  readonly startTool: (toolName: string, args: unknown, options?: StartToolOptions) => Promise<ToolHandle>;
  readonly endTool: (tool: ToolHandle, options?: EndToolOptions) => Promise<void>;
  readonly streamUpdate: (
    assistantMessageEvent: Record<string, unknown>,
    message?: Record<string, unknown>,
  ) => Promise<void>;
  readonly assistantEnd: (
    stopReason?: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted',
    content?: Record<string, unknown>[],
  ) => Promise<void>;
  readonly finish: (outcome?: 'completed' | 'aborted' | 'error') => Promise<void>;
  readonly handlers: ReadonlyMap<string, Set<MockHandler>>;
  readonly commands: ReadonlyMap<string, MockCommand>;
  readonly registeredFlags: ReadonlyMap<string, MockFlagDefinition>;
  readonly titles: string[];
  readonly notifications: NotificationRecord[];
  readonly rename: (nextName: string | undefined) => void;
  readonly title: string | undefined;
}

async function createSession(options: CreateSessionOptions = {}): Promise<MockSession> {
  const {
    mode = 'tui',
    hasUI = true,
    cwd = defaultCwd,
    flags = {},
    setTitleImpl,
  } = options;
  let sessionName: string | undefined = Object.hasOwn(options, 'name') ? options.name : taskName;

  const handlers = new Map<string, Set<MockHandler>>();
  const commands = new Map<string, MockCommand>();
  const registeredFlags = new Map<string, MockFlagDefinition>();
  const titles: string[] = [];
  const notifications: NotificationRecord[] = [];
  let nextToolId = 0;

  const ctx = {
    mode,
    hasUI,
    cwd,
    ui: {
      setTitle(title: string) {
        if (setTitleImpl) setTitleImpl(title, titles);
        else titles.push(title);
      },
      notify(message: string, type?: 'info' | 'warning' | 'error') {
        notifications.push({ message, type });
      },
    },
  } as unknown as ExtensionContext;

  const pi = {
    on(type: string, handler: MockHandler) {
      let listeners = handlers.get(type);
      if (!listeners) {
        listeners = new Set();
        handlers.set(type, listeners);
      }
      listeners.add(handler);
      return () => listeners.delete(handler);
    },
    registerFlag(flagName: string, flagOptions: MockFlagDefinition) {
      registeredFlags.set(flagName, flagOptions);
    },
    getFlag(flagName: string) {
      if (Object.hasOwn(flags, flagName)) return flags[flagName];
      return registeredFlags.get(flagName)?.default;
    },
    registerCommand(commandName: string, commandOptions: MockCommand) {
      commands.set(commandName, commandOptions);
    },
    getSessionName: () => sessionName,
  } as unknown as ExtensionAPI;

  install(pi);

  async function emit(type: string, fields: Record<string, unknown> = {}): Promise<void> {
    for (const handler of handlers.get(type) ?? []) {
      await handler({ type, ...fields }, ctx);
    }
  }

  async function runCommand(commandName: string, args = ''): Promise<void> {
    const command = commands.get(commandName);
    assert.ok(command, `Command ${commandName} should be registered`);
    await command.handler(args, ctx as unknown as ExtensionCommandContext);
  }

  async function startTool(
    toolName: string,
    args: unknown,
    toolOptions: StartToolOptions = {},
  ): Promise<ToolHandle> {
    const id = ++nextToolId;
    const { parentToolCallId } = toolOptions;
    const toolCallId = parentToolCallId ? `${parentToolCallId}/${id}` : `call_${id}`;
    const tool: ToolHandle = parentToolCallId
      ? { toolName, toolCallId, parentToolCallId }
      : { toolName, toolCallId };
    await emit('tool_execution_start', { ...tool, args });
    return tool;
  }

  async function endTool(tool: ToolHandle, endOptions: EndToolOptions = {}): Promise<void> {
    const isError = endOptions.isError ?? false;
    const durationMs = Object.hasOwn(endOptions, 'durationMs') ? endOptions.durationMs : 10;
    const payload: Record<string, unknown> = { ...tool, result: { content: [] }, isError };
    if (durationMs !== undefined) payload.durationMs = durationMs;
    await emit('tool_execution_end', payload);
  }

  async function streamUpdate(
    assistantMessageEvent: Record<string, unknown>,
    message: Record<string, unknown> = { role: 'assistant', content: [] },
  ): Promise<void> {
    await emit('message_update', { message, assistantMessageEvent });
  }

  async function assistantEnd(
    stopReason: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted' = 'stop',
    content: Record<string, unknown>[] = [],
  ): Promise<void> {
    await emit('message_end', {
      message: {
        role: 'assistant',
        content,
        stopReason,
      },
    });
  }

  async function finish(outcome: 'completed' | 'aborted' | 'error' = 'completed'): Promise<void> {
    const stopReason = outcome === 'error' ? 'error' : outcome === 'aborted' ? 'aborted' : 'stop';
    await assistantEnd(stopReason);
    await emit('agent_end', { messages: [] });
    await emit('agent_settled', { aborted: outcome === 'aborted' });
  }

  await emit('session_start', { reason: 'startup' });
  return {
    emit,
    runCommand,
    startTool,
    endTool,
    streamUpdate,
    assistantEnd,
    finish,
    handlers,
    commands,
    registeredFlags,
    titles,
    notifications,
    rename: (nextName: string | undefined) => { sessionName = nextName; },
    get title() { return titles.at(-1); },
  };
}

function assertWorkingTitle(session: MockSession, step: string): void {
  const title = session.title ?? '';
  assert.match(title, /登录修复/u);
  assert.ok(title.includes(step), `Expected ${JSON.stringify(title)} to include ${step}`);
}

test('does not subscribe to actionable agent_before_settle boundary', async () => {
  const session = await createSession();
  assert.equal(session.handlers.has('agent_before_settle'), false);
});

test('agent_start establishes the task and repeated tool purposes advance only once', async () => {
  const session = await createSession();
  const beforeStart = session.titles.length;
  await session.emit('agent_start');
  assert.ok(session.titles.length > beforeStart);
  assert.match(session.title ?? '', /登录修复/u);

  const first = await session.startTool('bash', {
    command: 'npm run test:auth',
    displaySummary: '验证登录流程',
  });
  assertWorkingTitle(session, '验证登录流程');
  assert.doesNotMatch(session.title ?? '', /npm run test:auth/u);
  await session.endTool(first);

  const afterFirst = session.titles.length;
  const second = await session.startTool('bash', {
    command: 'npm run test:auth-integration',
    displaySummary: '验证登录流程',
  });
  assertWorkingTitle(session, '验证登录流程');
  assert.equal(session.titles.length, afterFirst);
  await session.endTool(second);

  const edit = await session.startTool('edit', {
    path: `${defaultCwd}/src/login.js`,
    display: { name: '修改登录校验' },
  });
  assertWorkingTitle(session, '修改登录校验');
  await session.endTool(edit);
});

test('consecutive generic reads group after the first basename and editing advances the title', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  const first = await session.startTool('read', { path: `${defaultCwd}/src/login.js` });
  assertWorkingTitle(session, 'login.js');
  assert.doesNotMatch(session.title ?? '', /private-checkouts|\bsrc\//u);
  await session.endTool(first);

  const afterFirst = session.titles.length;
  for (const name of ['session.js', 'password.js']) {
    const read = await session.startTool('read', { path: `${defaultCwd}/src/${name}` });
    assert.match(session.title ?? '', /登录修复/u);
    assert.match(session.title ?? '', /login\.js|检查|检查文件/u);
    await session.endTool(read);
  }
  for (const title of session.titles.slice(afterFirst)) {
    assert.doesNotMatch(title, /session\.js|password\.js|private-checkouts/u);
  }

  const readTitle = session.title;
  const edit = await session.startTool('edit', { path: `${defaultCwd}/src/auth-store.js` });
  assert.notEqual(session.title, readTitle);
  assert.match(session.title ?? '', /登录修复/u);
  assert.match(session.title ?? '', /auth-store\.js|修改/u);
  assert.doesNotMatch(session.title ?? '', /private-checkouts|\bsrc\//u);
  await session.endTool(edit);
});

test('a named parent keeps its title while nested tools run across multiple levels', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const parent = await session.startTool('codemode', { displaySummary: '检查登录模块' });
  assertWorkingTitle(session, '检查登录模块');
  const parentTitle = session.title;
  const parentWrites = session.titles.length;

  const child = await session.startTool('bash', { displaySummary: '检查会话令牌' }, {
    parentToolCallId: parent.toolCallId,
  });
  const grandChild = await session.startTool('read', { path: `${defaultCwd}/src/token.js` }, {
    parentToolCallId: child.toolCallId,
  });
  await session.endTool(grandChild);
  await session.endTool(child);
  assert.equal(session.title, parentTitle);
  for (const title of session.titles.slice(parentWrites)) assert.equal(title, parentTitle);

  await session.endTool(parent);
  const next = await session.startTool('edit', { displaySummary: '更新登录逻辑' });
  assertWorkingTitle(session, '更新登录逻辑');
  await session.endTool(next);
});

test('unlabelled codemode and multi_tool_use.parallel defer to child tool events', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const before = session.titles.length;
  const cm = await session.startTool('codemode', { code: 'tools.read(...)' });
  assert.equal(session.titles.length, before);

  const parallel = await session.startTool('multi_tool_use.parallel', {}, {
    parentToolCallId: cm.toolCallId,
  });
  assert.equal(session.titles.length, before);

  const child = await session.startTool('edit', { path: `${defaultCwd}/src/app.js` }, {
    parentToolCallId: parallel.toolCallId,
  });
  assertWorkingTitle(session, '修改 app.js');
  await session.endTool(child);
  await session.endTool(parallel);
  await session.endTool(cm);
});

test('Agent tool uses description as declared summary', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const agent = await session.startTool('Agent', { description: '排查 OAuth 回调' });
  assertWorkingTitle(session, '排查 OAuth 回调');
  const child = await session.startTool('read', { path: `${defaultCwd}/src/oauth.js` }, {
    parentToolCallId: agent.toolCallId,
  });
  await session.endTool(child);
  assertWorkingTitle(session, '排查 OAuth 回调');
  await session.endTool(agent);
});

test('parallel tools restore to remaining active tool when fast tool completes first', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const slow = await session.startTool('bash', { displaySummary: '运行全量集成测试' });
  assertWorkingTitle(session, '运行全量集成测试');

  const fast = await session.startTool('edit', { path: `${defaultCwd}/src/fix.js` });
  assertWorkingTitle(session, '修改 fix.js');

  await session.endTool(fast);
  assertWorkingTitle(session, '运行全量集成测试');

  await session.endTool(slow);
  assertWorkingTitle(session, '运行全量集成测试');
});

test('blocked or invalid tool calls revert step and do not pollute firstStep', async () => {
  const session = await createSession();
  session.rename(undefined);
  await session.emit('agent_start');

  const blocked = await session.startTool('bash', { displaySummary: '危险删除操作' });
  assert.equal(session.title, '危险删除操作 · pi-tt');
  await session.endTool(blocked, { isError: true, durationMs: undefined });
  assert.equal(session.title, '执行中 · pi-tt');

  const valid = await session.startTool('edit', { path: `${defaultCwd}/src/safe.js` });
  assert.equal(session.title, '修改 safe.js · pi-tt');
  await session.endTool(valid);
  await session.finish();
  assert.equal(session.title, '修改 safe.js · 已完成');
});

test('prompt waiting takes precedence and ending the prompt reveals the current step', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const first = await session.startTool('bash', { displaySummary: '核对配置' });
  assertWorkingTitle(session, '核对配置');

  await session.emit('ui_prompt_start', prompt);
  assertWorkingTitle(session, '待确认');
  const waitingWrites = session.titles.length;
  await session.endTool(first);
  const next = await session.startTool('edit', { displaySummary: '更新配置' });
  assert.match(session.title ?? '', waiting);
  for (const title of session.titles.slice(waitingWrites)) assert.match(title, waiting);

  await session.emit('ui_prompt_end', prompt);
  assertWorkingTitle(session, '更新配置');
  assert.doesNotMatch(session.title ?? '', waiting);
  await session.endTool(next);
});

for (const [outcome, status] of [
  ['error', '失败'],
  ['aborted', '已中断'],
  ['completed', '已完成'],
] as const) {
  test(`a run with outcome ${outcome} retains ${status} until the next run`, async () => {
    const session = await createSession();
    await session.emit('agent_start');
    const tool = await session.startTool('bash', { displaySummary: '运行登录测试' });
    await session.endTool(tool);
    await session.finish(outcome);
    assert.equal(session.title, `${taskName} · ${status}`);

    await session.emit('thinking_level_select', { previousLevel: 'low', level: 'medium' });
    assert.equal(session.title, `${taskName} · ${status}`);

    session.rename('会话复查');
    await session.emit('agent_start');
    assert.match(session.title ?? '', /会话复查/u);
    assert.doesNotMatch(session.title ?? '', /失败|已中断|已完成|运行登录测试/u);
    await session.finish();
    assert.equal(session.title, '会话复查 · 已完成');
  });
}

test('session_info_changed updates title synchronously during run and while settled, but not when idle', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const tool = await session.startTool('bash', { displaySummary: '检查认证' });

  session.rename('登录重构');
  await session.emit('session_info_changed', { name: '登录重构' });
  assert.equal(session.title, '检查认证 · 登录重构');

  await session.endTool(tool);
  await session.finish();
  assert.equal(session.title, '登录重构 · 已完成');

  session.rename('最终命名');
  await session.emit('session_info_changed', { name: '最终命名' });
  assert.equal(session.title, '最终命名 · 已完成');

  // Clearing settled status via /tree returns to default title and clears lastTitle.
  await session.emit('session_tree', { newLeafId: 'leaf1', oldLeafId: 'leaf0' });
  assert.equal(session.title, 'π - 最终命名 - pi-tt');

  const countBeforeIdleRename = session.titles.length;
  session.rename('空闲命名');
  await session.emit('session_info_changed', { name: '空闲命名' });
  assert.equal(session.titles.length, countBeforeIdleRename);
});

test('idle dialog open and close restores default title without leaving stale state', async () => {
  const session = await createSession();
  await session.emit('ui_prompt_start', prompt);
  assert.equal(session.title, '待确认 · 登录修复');

  await session.emit('ui_prompt_end', prompt);
  assert.equal(session.title, 'π - 登录修复 - pi-tt');

  const writesAfterClose = session.titles.length;
  session.rename('空闲改名');
  await session.emit('session_info_changed', { name: '空闲改名' });
  assert.equal(session.titles.length, writesAfterClose);
});

test('compaction lifecycle updates title during run and manual /compact', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.assistantEnd('stop');
  await session.emit('session_before_compact', { reason: 'threshold', willRetry: false });
  assert.equal(session.title, '压缩上下文 · 登录修复');

  await session.emit('session_compact_failed', { reason: 'threshold', aborted: false, willRetry: false });
  assert.equal(session.title, '执行中 · 登录修复');
  await session.emit('agent_end', { messages: [] });
  await session.emit('agent_settled', { aborted: false });
  assert.equal(session.title, '登录修复 · 失败');

  // Manual compaction outside a run.
  await session.emit('session_before_compact', { reason: 'manual', willRetry: false });
  assert.equal(session.title, '压缩上下文 · 登录修复');
  await session.emit('session_compact', { reason: 'manual', fromExtension: false, willRetry: false });
  assert.equal(session.title, '登录修复 · 已完成');

  // Cancelled manual compaction outside a run.
  await session.emit('session_before_compact', { reason: 'manual', willRetry: false });
  await session.emit('session_compact_failed', { reason: 'manual', aborted: true, willRetry: false });
  assert.equal(session.title, '登录修复 · 已中断');
});

test('unnamed run upgrades initial read-only step to first substantive step and falls back to read or project', async () => {
  const session = await createSession({ name: undefined });
  await session.emit('agent_start');
  const read = await session.startTool('read', { path: `${defaultCwd}/src/a.js` });
  await session.endTool(read);
  const edit = await session.startTool('edit', { path: `${defaultCwd}/src/auth.js` });
  await session.endTool(edit);
  await session.finish();
  assert.equal(session.title, '修改 auth.js · 已完成');

  // Pure read-only run settles under the read step.
  await session.emit('agent_start');
  const onlyRead = await session.startTool('read', { path: `${defaultCwd}/src/only.js` });
  await session.endTool(onlyRead);
  await session.finish();
  assert.equal(session.title, '检查 only.js · 已完成');

  // Run without tools settles under project basename.
  await session.emit('agent_start');
  await session.finish();
  assert.equal(session.title, 'pi-tt · 已完成');
});

test('rpc mode writes titles while print and json modes stay silent', async () => {
  const rpc = await createSession({ mode: 'rpc', hasUI: true });
  await rpc.emit('agent_start');
  const rpcTool = await rpc.startTool('bash', { displaySummary: '运行登录测试' });
  await rpc.endTool(rpcTool);
  await rpc.finish();
  assert.equal(rpc.title, `${taskName} · 已完成`);

  for (const { mode, hasUI } of [
    { mode: 'print', hasUI: false },
    { mode: 'json', hasUI: false },
  ] as const) {
    const session = await createSession({ mode, hasUI });
    await session.emit('agent_start');
    const tool = await session.startTool('bash', { displaySummary: '运行登录测试' });
    await session.emit('ui_prompt_start', prompt);
    await session.emit('ui_prompt_end', prompt);
    await session.emit('session_before_compact', { reason: 'manual', willRetry: false });
    await session.emit('session_compact', { reason: 'manual', fromExtension: false, willRetry: false });
    await session.endTool(tool);
    await session.finish();
    await session.emit('session_shutdown', { reason: 'quit' });
    assert.deepEqual(session.titles, []);
  }
});

test('titles keep letters, numbers and punctuation, normalize spaces and remove symbol sequences before truncating', async () => {
  const controls = '\n\r\t\u0000\u0007\u007f\u0085\u200e\u2028\u2029\u202e';
  const decoration = '👨‍👩‍👧‍👦🏳️‍🌈👍🏽1️⃣#⃣→★＋'.repeat(60);
  const session = await createSession({ name: `${decoration}登录${controls}修复 ２.０！` });
  await session.emit('agent_start');
  assert.equal(session.title, '执行中 · 登录 修复 ２.０！');
  await session.finish();

  const longText = 'x'.repeat(2048);
  session.rename(taskName);
  await session.emit('agent_start');
  const tool = await session.startTool('bash', { displaySummary: `[[In progress]] 🧪 Cafe\u0301（v2）✓：state[0]！ ${longText}` });
  assertWorkingTitle(session, 'Café（v2）：state[0]！');
  assert.ok(session.title?.includes('…'));
  await session.endTool(tool);
  await session.finish();

  for (const title of session.titles) {
    assert.doesNotMatch(title, /[^\p{L}\p{N}\p{P} ]/u);
    assert.ok([...title].length <= 256, 'Expected at most 256 characters in a terminal title');
  }
});

test('symbol-only names and summaries fall back to readable titles', async () => {
  const session = await createSession({ name: '🚧', cwd: '/work/🧪proj✓' });
  await session.emit('agent_start');
  assert.equal(session.title, '执行中 · proj');
  const tool = await session.startTool('edit', { displaySummary: '[[Review]]✅→', path: '/src/★fix٢.ts' });
  assert.equal(session.title, '修改 fix٢.ts · proj');
  await session.endTool(tool);
  await session.finish();
  assert.equal(session.title, '修改 fix٢.ts · 已完成');
});

test('basename handles dot, dot-dot, and root cwd cleanly', async () => {
  const session = await createSession({ name: undefined, cwd: '/' });
  await session.emit('agent_start');
  assert.equal(session.title, '执行中 · Pi');

  const lsDot = await session.startTool('ls', { path: '.' });
  assert.equal(session.title, '检查文件 · Pi');
  await session.endTool(lsDot);

  const findDotSlash = await session.startTool('find', { path: './' });
  assert.equal(session.title, '查找文件 · Pi');
  await session.endTool(findDotSlash);

  const grepParent = await session.startTool('grep', { path: '..' });
  assert.equal(session.title, '查找文件 · Pi');
  await session.endTool(grepParent);

  await session.finish();
  assert.equal(session.title, '检查文件 · 已完成');

  await session.emit('agent_start');
  await session.finish();
  assert.equal(session.title, 'Pi · 已完成');
});

test('activity === context deduplicates repeated segment in working title', async () => {
  const session = await createSession({ name: '运行测试' });
  await session.emit('agent_start');
  const testCall = await session.startTool('bash', { command: 'npm test' });
  assert.equal(session.title, '运行测试');
  await session.endTool(testCall);
});

test('shell tools classify git inspection, tests, load_tools, and powershell without leaking commands', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  const load = await session.startTool('load_tools', { names: ['grep'] });
  assertWorkingTitle(session, '加载工具');
  await session.endTool(load);

  const gitC = await session.startTool('bash', { command: 'cd repo && git -C sub --no-pager diff -- src/login.js' });
  assertWorkingTitle(session, '检查代码改动');
  await session.endTool(gitC);

  const writesBefore = session.titles.length;
  const status = await session.startTool('bash', { command: 'git status --short' });
  assert.equal(session.titles.length, writesBefore);
  await session.endTool(status);

  const testCases = [
    ['bash', 'NODE_ENV=test npm run test:auth -- --watch=false'],
    ['bash', 'npx vitest run'],
    ['bash', 'python3 -m pytest tests/'],
    ['bash', 'npm   test'],
    ['powershell', 'cargo test --workspace'],
  ] as const;
  for (const [toolName, command] of testCases) {
    const call = await session.startTool(toolName, { command });
    assertWorkingTitle(session, '运行测试');
    await session.endTool(call);
  }

  const secret = await session.startTool('bash', {
    command: `node ${defaultCwd}/scripts/rebuild-login.js --token=DUMMY_SECRET`,
  });
  assertWorkingTitle(session, '运行命令');
  await session.endTool(secret);
  await session.finish();

  for (const title of session.titles) {
    assert.doesNotMatch(title, /node\s+|private-checkouts|--token|DUMMY_SECRET|vitest|pytest/u);
  }
});

test('an automatically continued activity only shows its final outcome', async () => {
  const session = await createSession({ name: undefined });
  await session.emit('agent_start');
  await session.startTool('bash', { displaySummary: '验证修复' });
  await session.assistantEnd('error');
  await session.emit('agent_end', { messages: [] });
  await session.emit('agent_start');
  await session.startTool('bash', { displaySummary: '重新验证' });
  await session.finish('completed');
  assert.equal(session.title, '验证修复 · 已完成');
  assert.equal(session.titles.some((title) => title.endsWith(' · 失败')), false);
});

test('session shutdown clears active task on reload and restores base title on quit', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const tool = await session.startTool('bash', { displaySummary: '检查旧会话' });
  await session.endTool(tool);
  await session.assistantEnd('error');
  await session.emit('agent_end', { messages: [] });
  await session.emit('session_shutdown', { reason: 'reload' });

  const shutdownWrites = session.titles.length;
  await session.emit('agent_settled', { aborted: false });
  assert.equal(session.titles.length, shutdownWrites);

  session.rename('新会话');
  await session.emit('session_start', { reason: 'reload' });
  await session.emit('agent_start');
  assert.match(session.title ?? '', /新会话/u);
  assert.doesNotMatch(session.title ?? '', /检查旧会话|失败/u);
  await session.finish();
  assert.equal(session.title, '新会话 · 已完成');

  // Quit restores the base title.
  await session.emit('session_shutdown', { reason: 'quit' });
  assert.equal(session.title, 'π - 新会话 - pi-tt');
});

test('session_shutdown on quit tolerates setTitle throwing on closed stdout', async () => {
  let shouldThrow = false;
  const session = await createSession({
    setTitleImpl(title, titles) {
      if (shouldThrow) throw new Error('EIO');
      titles.push(title);
    },
  });
  await session.emit('agent_start');
  shouldThrow = true;
  await assert.doesNotReject(() => session.emit('session_shutdown', { reason: 'quit' }));
});

test('/tt command toggles updates and switches language cleanly', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const tool = await session.startTool('edit', { path: `${defaultCwd}/src/auth.js` });
  assert.equal(session.title, '修改 auth.js · 登录修复');

  await session.runCommand('tt', 'en');
  assert.equal(session.title, '修改 auth.js · 登录修复');
  await session.endTool(tool);

  const nextTool = await session.startTool('bash', { command: 'npm test' });
  assert.equal(session.title, 'Running tests · 登录修复');
  await session.endTool(nextTool);
  await session.finish();
  assert.equal(session.title, '登录修复 · Done');

  await session.runCommand('tt', 'zh');
  assert.equal(session.title, '登录修复 · 已完成');

  await session.runCommand('tt', 'off');
  assert.equal(session.title, 'π - 登录修复 - pi-tt');
  const countOff = session.titles.length;
  await session.emit('agent_start');
  assert.equal(session.titles.length, countOff);

  await session.runCommand('tt', 'on');
  await session.runCommand('tt', 'status');
  assert.ok(session.notifications.length >= 4);
});

test('CLI flags --no-tt and --tt-lang configure initial behavior', async () => {
  const disabled = await createSession({ flags: { 'no-tt': true } });
  await disabled.emit('agent_start');
  await disabled.finish();
  assert.deepEqual(disabled.titles, []);

  const english = await createSession({ flags: { 'tt-lang': 'en' } });
  await english.emit('agent_start');
  assert.equal(english.title, 'Working · 登录修复');
  await english.finish('aborted');
  assert.equal(english.title, '登录修复 · Aborted');
});

test('streaming thinking bold headers update live across sections and prevent undeclared tool downgrade', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.emit('turn_start', { turnIndex: 0, timestamp: 1 });
  await session.emit('message_start', { message: { role: 'assistant', content: [] } });
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });

  // Incomplete heading and mid-sentence bold tokens must not update the title prematurely.
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '**Inspecting' });
  assert.equal(session.title, '执行中 · 登录修复');

  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: ' token flow**\nI suspect **auth.ts** has a bug.\n' });
  assertWorkingTitle(session, 'Inspecting token flow');
  assert.doesNotMatch(session.title ?? '', /auth\.ts/u);

  // Second bold section updates live.
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '\n**排查 `OAuth` 回调校验**：\n准备检查相关代码。' });
  assertWorkingTitle(session, '排查 OAuth 回调校验');

  await session.streamUpdate({ type: 'thinking_end', contentIndex: 0, content: '' });

  // Undeclared read and generic bash in the same turn must not overwrite the rich narrative step.
  const read = await session.startTool('read', { path: `${defaultCwd}/src/oauth.js` });
  assertWorkingTitle(session, '排查 OAuth 回调校验');
  await session.endTool(read);

  const cmd = await session.startTool('bash', { command: 'node scripts/custom-check.js' });
  assertWorkingTitle(session, '排查 OAuth 回调校验');
  await session.endTool(cmd);
});

test('heading-only thinking block promotes cleanly on thinking_end', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '**Deriving perfect squares**' });
  assert.equal(session.title, '执行中 · 登录修复');

  await session.streamUpdate({
    type: 'thinking_end',
    contentIndex: 0,
    content: '**Deriving perfect squares**',
  });
  assertWorkingTitle(session, 'Deriving perfect squares');
});

test('commentary text phase promotes summary while final_answer does not, and thinking header takes precedence', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  const commentarySig = JSON.stringify({ v: 1, id: 'msg_1', phase: 'commentary' });
  const finalSig = JSON.stringify({ v: 1, id: 'msg_2', phase: 'final_answer' });

  await session.streamUpdate({
    type: 'text_end',
    contentIndex: 0,
    content: '好的，我先检查 `extension.ts` 中的状态流转逻辑。然后再确认测试。',
    partial: { role: 'assistant', content: [{ type: 'text', text: '', textSignature: commentarySig }] },
  });
  assertWorkingTitle(session, '检查 extension.ts 中的状态流转逻辑');

  await session.streamUpdate({
    type: 'text_end',
    contentIndex: 1,
    content: 'All done! Here is the final explanation.',
    partial: { role: 'assistant', content: [{}, { type: 'text', text: '', textSignature: finalSig }] },
  });
  assertWorkingTitle(session, '检查 extension.ts 中的状态流转逻辑');

  // If a thinking bold heading already exists in the same turn, commentary does not replace it.
  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '**验证重试恢复路径**\nDetails...' });
  await session.streamUpdate({ type: 'thinking_end', contentIndex: 0, content: '**验证重试恢复路径**\nDetails...' });
  assertWorkingTitle(session, '验证重试恢复路径');

  await session.streamUpdate({
    type: 'text_end',
    contentIndex: 1,
    content: 'Let me check something else now.',
    partial: { role: 'assistant', content: [{}, { type: 'text', text: '', textSignature: commentarySig }] },
  });
  assertWorkingTitle(session, '验证重试恢复路径');
});

test('untagged pre-tool text promotes on toolcall_start while pure final answer text stays quiet', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  // Pure final answer without toolcall_start must not hijack title.
  await session.streamUpdate({ type: 'text_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'text_delta', contentIndex: 0, delta: 'Here is how the login flow works.' });
  await session.streamUpdate({ type: 'text_end', contentIndex: 0, content: 'Here is how the login flow works.' });
  assert.equal(session.title, '执行中 · 登录修复');
  await session.finish();
  assert.equal(session.title, '登录修复 · 已完成');

  // Pre-tool narration promotes at toolcall_start.
  await session.emit('agent_start');
  await session.streamUpdate({ type: 'text_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'text_delta', contentIndex: 0, delta: "Let me inspect the OAuth callback handler. I'll read the file now." });
  await session.streamUpdate({ type: 'toolcall_start', contentIndex: 1 });
  assertWorkingTitle(session, 'Inspect the OAuth callback handler');
});

test('plain-prose thinking fallback extracts action intent on toolcall_start and skips meta chatter', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  // Meta chatter should be ignored.
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: 'The user wants me to inspect the project structure.' });
  await session.streamUpdate({ type: 'toolcall_start', contentIndex: 1 });
  assert.equal(session.title, '执行中 · 登录修复');

  // Next turn with clear action intent should promote at toolcall_start.
  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '我先查看测试文件中的断言逻辑。' });
  await session.streamUpdate({ type: 'toolcall_start', contentIndex: 1 });
  assertWorkingTitle(session, '查看测试文件中的断言逻辑');
});

test('message_end non-streaming fallback promotes bold heading and pre-tool text', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.assistantEnd('toolUse', [
    { type: 'thinking', thinking: '**定位会话状态泄漏**\n检查 reset 逻辑。' },
  ]);
  assertWorkingTitle(session, '定位会话状态泄漏');

  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.assistantEnd('toolUse', [
    { type: 'text', text: 'Next, verify the edge case in unit tests.' },
  ]);
  assertWorkingTitle(session, 'Next, verify the edge case in unit tests');
});

test('multi-turn transitions preserve previous rich title and allow declared tools to advance', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '**修复鉴权中间件**\nDetails' });
  await session.streamUpdate({ type: 'thinking_end', contentIndex: 0, content: '**修复鉴权中间件**\nDetails' });
  assertWorkingTitle(session, '修复鉴权中间件');

  // Starting next turn must not flash back to 执行中.
  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.emit('message_start', { message: { role: 'assistant', content: [] } });
  assertWorkingTitle(session, '修复鉴权中间件');

  // Silent generic bash or read-only tool in next turn must not downgrade tier-2 narrative.
  const silentRead = await session.startTool('read', { path: `${defaultCwd}/src/index.ts` });
  assertWorkingTitle(session, '修复鉴权中间件');
  await session.endTool(silentRead);

  const silentBash = await session.startTool('bash', { command: 'node scripts/custom.js' });
  assertWorkingTitle(session, '修复鉴权中间件');
  await session.endTool(silentBash);

  // Explicit declared tool (e.g. bash description or update_plan) DOES advance the title.
  const planTool = await session.startTool('update_plan', {
    plan: [
      { step: '分析问题', status: 'completed' },
      { step: '补齐边界测试', status: 'in_progress' },
    ],
  });
  assertWorkingTitle(session, '补齐边界测试');
  await session.endTool(planTool);

  const todoTool = await session.startTool('TodoWrite', {
    todos: [
      { content: 'Run full check', activeForm: '校验完整回归测试', status: 'in_progress' },
    ],
  });
  assertWorkingTitle(session, '校验完整回归测试');
  await session.endTool(todoTool);

  // Plan tool with no in_progress item is ignored without overwriting title.
  const donePlan = await session.startTool('update_plan', {
    plan: [{ step: '全部完成', status: 'completed' }],
  });
  assertWorkingTitle(session, '校验完整回归测试');
  await session.endTool(donePlan);

  const describedBash = await session.startTool('bash', {
    command: 'node scripts/verify.js',
    description: '执行回归校验脚本',
  });
  assertWorkingTitle(session, '执行回归校验脚本');
  await session.endTool(describedBash);
});

test('expanded shell classification and grep safe pattern fallback work in zh and en without leaking paths', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  const casesZh = [
    ['npx tsc --noEmit', '类型检查'],
    ['npm run build', '构建项目'],
    ['npx eslint src/', '代码检查'],
    ['npm install zod', '安装依赖'],
    ['git commit -m "secret message"', '提交代码改动'],
    ['git push origin main', '推送代码'],
    ['rg "token" src/', '搜索代码'],
    ['gh pr view 42', '处理 PR'],
    ['cd repo && git status && npm run build', '构建项目'],
  ] as const;

  for (const [command, expected] of casesZh) {
    const call = await session.startTool('bash', { command });
    assertWorkingTitle(session, expected);
    await session.endTool(call);
  }

  const grepWithSymbol = await session.startTool('grep', { pattern: 'describeStep' });
  assertWorkingTitle(session, '搜索 describeStep');
  await session.endTool(grepWithSymbol);

  const grepWithRegexSecret = await session.startTool('grep', { pattern: 'token=(secret|123)' });
  assertWorkingTitle(session, '查找文件');
  assert.doesNotMatch(session.title ?? '', /secret|123/u);
  await session.endTool(grepWithRegexSecret);

  await session.runCommand('tt', 'en');
  const buildEn = await session.startTool('bash', { command: 'pnpm build' });
  assertWorkingTitle(session, 'Building project');
  await session.endTool(buildEn);

  for (const title of session.titles) {
    assert.doesNotMatch(title, /zod|origin|secret message|token=/u);
  }
});

test('unnamed session upgrades firstStep to rich narrative and settles under it', async () => {
  const session = await createSession({ name: undefined });
  await session.emit('agent_start');

  const read = await session.startTool('read', { path: `${defaultCwd}/src/a.js` });
  await session.endTool(read);
  assert.equal(session.title, '检查 a.js · pi-tt');

  const build = await session.startTool('bash', { command: 'npm run build' });
  await session.endTool(build);
  assert.equal(session.title, '构建项目 · pi-tt');

  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '**重构会话标题提取**\nMore details' });
  await session.streamUpdate({ type: 'thinking_end', contentIndex: 0, content: '**重构会话标题提取**\nMore details' });
  assert.equal(session.title, '重构会话标题提取 · pi-tt');

  await session.finish();
  assert.equal(session.title, '重构会话标题提取 · 已完成');
});

test('double-bracket tags disappear before title truncation and tool fallback', async () => {
  const session = await createSession({ name: `[[${'状态'.repeat(32)}]] 登录[v2]` });
  await session.emit('agent_start');
  assert.equal(session.title, '执行中 · 登录[v2]');

  const tool = await session.startTool('bash', {
    displaySummary: '[[Review]][[In progress]]核对 [OAuth](https://example.com) 回调[[备注]]：state[0]，重试！',
  });
  assert.equal(session.title, '核对 OAuth 回调：state[0]，重试！ · 登录[v2]');
  await session.endTool(tool);

  const fallback = await session.startTool('edit', { displaySummary: '[[Done]] [[]]', path: '/src/[[旧版]]auth.ts' });
  assert.equal(session.title, '修改 auth.ts · 登录[v2]');
  await session.endTool(fallback);
  await session.finish();
  assert.equal(session.title, '登录[v2] · 已完成');
});

test('a tag-only commentary line and punctuation inside tags do not hide the first sentence', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.assistantEnd('toolUse', [{
    type: 'text', text: '[[Investigate]][[已确认。]]\n我先检查 OAuth、回调和 state[0]。然后运行测试。',
  }]);
  assert.equal(session.title, '检查 OAuth、回调和 state[0] · 登录修复');
});

test('titles strip markdown syntax and html tags across all sources while preserving identifiers', async () => {
  const session = await createSession({ name: '**`登录` _修复_** <span>v2</span>' });
  await session.emit('agent_start');
  assert.equal(session.title, '执行中 · 登录 修复 v2');

  // Thinking header with links, inline code, strikethrough, and HTML tags.
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({
    type: 'thinking_delta',
    contentIndex: 0,
    delta: '**检查 [`auth.ts`](https://example.com) 中的 <code>OAuth</code> ~~旧~~ 逻辑**\nBody text',
  });
  assert.equal(session.title, '检查 auth.ts 中的 OAuth 旧 逻辑 · 登录 修复 v2');

  // Commentary / pre-tool text with HTML comments, headings, checkboxes, inline Chinese emphasis, and HTML tags.
  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  const commentarySig = JSON.stringify({ v: 1, id: 'msg_md', phase: 'commentary' });
  await session.streamUpdate({
    type: 'text_end',
    contentIndex: 0,
    content: '<!-- meta -->\n> - [x] ### **好的，我先**排查*回调*与 <b>user_id</b> 和 <kbd>Array<string></kbd> 处理！',
    partial: { role: 'assistant', content: [{ type: 'text', text: '', textSignature: commentarySig }] },
  });
  assert.equal(session.title, '排查回调与 user_id 和 Arraystring 处理 · 登录 修复 v2');

  // Declared tool summaries, display.name, bash.description, and plan/todo steps strip Markdown/HTML.
  const tool1 = await session.startTool('bash', {
    command: 'npm test',
    displaySummary: '### **运行** `unit_test` <mark>回归</mark>',
  });
  assert.equal(session.title, '运行 unit_test 回归 · 登录 修复 v2');
  await session.endTool(tool1);

  const tool2 = await session.startTool('edit', {
    path: `${defaultCwd}/src/auth.ts`,
    display: { name: '![icon](https://x.test/a.png) **更新** _auth_handler_ 逻辑' },
  });
  assert.equal(session.title, 'icon 更新 auth_handler 逻辑 · 登录 修复 v2');
  await session.endTool(tool2);

  const tool3 = await session.startTool('bash', {
    command: 'node check.js',
    description: '==验证== <em>边界</em> 情况 `2 * 3`',
  });
  assert.equal(session.title, '验证 边界 情况 2 * 3 · 登录 修复 v2');
  await session.endTool(tool3);

  const planTool = await session.startTool('update_plan', {
    plan: [{ step: '- [ ] **清理** `legacy_token` <small>代码</small>', status: 'in_progress' }],
  });
  assert.equal(session.title, '清理 legacy_token 代码 · 登录 修复 v2');
  await session.endTool(planTool);

  // Unclosed ** after sentence split must also be stripped cleanly.
  await session.emit('turn_start', { turnIndex: 2, timestamp: 3 });
  await session.streamUpdate({ type: 'text_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'text_delta', contentIndex: 0, delta: '**检查 `extension.ts`。** 更多内容' });
  await session.streamUpdate({ type: 'toolcall_start', contentIndex: 1 });
  assert.equal(session.title, '检查 extension.ts · 登录 修复 v2');

  await session.finish();
  assert.equal(session.title, '登录 修复 v2 · 已完成');
});
