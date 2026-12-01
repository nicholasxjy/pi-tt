import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import install from '../extension.ts';

const taskName = '登录修复';
const defaultCwd = '/work/private-checkouts/pi-tt';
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
  readonly mode?: ExtensionContext['mode'];
  readonly hasUI?: boolean;
  readonly cwd?: string;
  readonly flags?: Readonly<Record<string, boolean | string | undefined>>;
  readonly setTitleImpl?: (title: string, titles: string[]) => void;
  readonly branch?: Record<string, unknown>[];
}

interface SavedEntry {
  readonly type: 'custom';
  readonly customType: string;
  readonly data: unknown;
}

interface SummaryModelCall {
  readonly model: unknown;
  readonly context: {
    readonly systemPrompt: string;
    readonly messages: readonly { role: string; content: string; timestamp: number }[];
  };
  readonly options: {
    readonly maxTokens: number;
    readonly cacheRetention: string;
    readonly signal: AbortSignal;
  };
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
  readonly finish: (outcome?: 'completed' | 'aborted' | 'error', reply?: string) => Promise<void>;
  readonly userPrompt: (text?: string, source?: 'interactive' | 'rpc') => Promise<void>;
  readonly mockModel: (
    responder: (model: unknown, context: SummaryModelCall['context'], options: SummaryModelCall['options']) => unknown,
    model?: Record<string, unknown>,
  ) => SummaryModelCall[];
  readonly setBranch: (entries: Record<string, unknown>[]) => void;
  readonly handlers: ReadonlyMap<string, Set<MockHandler>>;
  readonly commands: ReadonlyMap<string, MockCommand>;
  readonly registeredFlags: ReadonlyMap<string, MockFlagDefinition>;
  readonly titles: string[];
  readonly notifications: NotificationRecord[];
  readonly saved: SavedEntry[];
  readonly ctx: Record<string, unknown>;
  readonly pi: Record<string, unknown>;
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
  const saved: SavedEntry[] = [];
  let branch: Record<string, unknown>[] = options.branch ? [...options.branch] : [];
  let nextToolId = 0;

  const ctx = {
    mode,
    hasUI,
    cwd,
    sessionManager: {
      getBranch: () => branch,
    },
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
    appendEntry(customType: string, data: unknown) {
      const savedEntry: SavedEntry = { type: 'custom', customType, data };
      saved.push(savedEntry);
      branch.push(savedEntry as unknown as Record<string, unknown>);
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

  async function finish(outcome: 'completed' | 'aborted' | 'error' = 'completed', reply = 'Final reply.'): Promise<void> {
    const stopReason = outcome === 'error' ? 'error' : outcome === 'aborted' ? 'aborted' : 'stop';
    const content = [{ type: 'text', text: reply }];
    await assistantEnd(stopReason, content);
    await emit('agent_end', { messages: [{ role: 'assistant', content, stopReason }] });
    await emit('agent_settled', { aborted: outcome === 'aborted' });
  }

  async function userPrompt(text = '', source: 'interactive' | 'rpc' = 'interactive'): Promise<void> {
    await emit('input', { text, source });
    await emit('before_agent_start', { messageType: 'user', prompt: text });
  }

  function mockModel(
    responder: (model: unknown, context: SummaryModelCall['context'], options: SummaryModelCall['options']) => unknown,
    model: Record<string, unknown> = { id: 'summary-model', provider: 'test' },
  ): SummaryModelCall[] {
    const calls: SummaryModelCall[] = [];
    const mutableCtx = ctx as unknown as Record<string, unknown>;
    mutableCtx.model = model;
    mutableCtx.modelRegistry = {
      streamSimple(
        m: unknown,
        context: SummaryModelCall['context'],
        streamOptions: SummaryModelCall['options'],
      ) {
        calls.push({ model: m, context, options: streamOptions });
        return { result: () => Promise.resolve().then(() => responder(m, context, streamOptions)) };
      },
    };
    return calls;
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
    userPrompt,
    mockModel,
    setBranch: (entries: Record<string, unknown>[]) => { branch = entries; },
    handlers,
    commands,
    registeredFlags,
    titles,
    notifications,
    saved,
    ctx: ctx as unknown as Record<string, unknown>,
    pi: pi as unknown as Record<string, unknown>,
    rename: (nextName: string | undefined) => { sessionName = nextName; },
    get title() { return titles.at(-1); },
  };
}

function assertEmptyTitle(session: MockSession): void {
  assert.equal(session.title ?? '', '');
}

function modelSummary(text: string) {
  return { stopReason: 'stop', content: [{ type: 'thinking', thinking: 'Draft' }, { type: 'text', text }] };
}

test('does not subscribe to actionable agent_before_settle boundary', async () => {
  const session = await createSession();
  assert.equal(session.handlers.has('agent_before_settle'), false);
});

test('a run without human input starts empty and repeated tool purposes advance only once', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  assertEmptyTitle(session);

  const first = await session.startTool('bash', {
    command: 'npm run test:auth',
    displaySummary: '验证登录流程',
  });
  assert.equal(session.title, '验证登录流程');
  assert.doesNotMatch(session.title ?? '', /npm run test:auth/u);
  await session.endTool(first);

  const afterFirst = session.titles.length;
  const second = await session.startTool('bash', {
    command: 'npm run test:auth-integration',
    displaySummary: '验证登录流程',
  });
  assert.equal(session.title, '验证登录流程');
  assert.equal(session.titles.length, afterFirst);
  await session.endTool(second);

  const edit = await session.startTool('edit', {
    path: `${defaultCwd}/src/login.js`,
    display: { name: '修改登录校验' },
  });
  assert.equal(session.title, '修改登录校验');
  await session.endTool(edit);
});

test('consecutive generic reads group after the first basename and editing advances the title', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  const first = await session.startTool('read', { path: `${defaultCwd}/src/login.js` });
  assert.equal(session.title, '检查 login.js');
  assert.doesNotMatch(session.title ?? '', /private-checkouts|\bsrc\//u);
  await session.endTool(first);

  const afterFirst = session.titles.length;
  for (const name of ['session.js', 'password.js']) {
    const read = await session.startTool('read', { path: `${defaultCwd}/src/${name}` });
    assert.equal(session.title, '检查文件');
    await session.endTool(read);
  }
  assert.deepEqual(session.titles.slice(afterFirst), ['检查文件']);

  const readTitle = session.title;
  const edit = await session.startTool('edit', { path: `${defaultCwd}/src/auth-store.js` });
  assert.notEqual(session.title, readTitle);
  assert.equal(session.title, '修改 auth-store.js');
  assert.doesNotMatch(session.title ?? '', /private-checkouts|\bsrc\//u);
  await session.endTool(edit);
});

test('a named parent keeps its title while nested tools run across multiple levels', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const parent = await session.startTool('codemode', { displaySummary: '检查登录模块' });
  assert.equal(session.title, '检查登录模块');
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
  assert.equal(session.title, '更新登录逻辑');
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
  assert.equal(session.title, '修改 app.js');
  await session.endTool(child);
  await session.endTool(parallel);
  await session.endTool(cm);
});

test('Agent tool uses description as declared summary', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const agent = await session.startTool('Agent', { description: '排查 OAuth 回调' });
  assert.equal(session.title, '排查 OAuth 回调');
  const child = await session.startTool('read', { path: `${defaultCwd}/src/oauth.js` }, {
    parentToolCallId: agent.toolCallId,
  });
  await session.endTool(child);
  assert.equal(session.title, '排查 OAuth 回调');
  await session.endTool(agent);
});

test('parallel tools restore to remaining active tool when fast tool completes first', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const slow = await session.startTool('bash', { displaySummary: '运行全量集成测试' });
  assert.equal(session.title, '运行全量集成测试');

  const fast = await session.startTool('edit', { path: `${defaultCwd}/src/fix.js` });
  assert.equal(session.title, '修改 fix.js');

  await session.endTool(fast);
  assert.equal(session.title, '运行全量集成测试');

  await session.endTool(slow);
  assert.equal(session.title, '运行全量集成测试');
});

test('blocked or invalid tools restore the previous summary', async () => {
  const session = await createSession();
  await session.userPrompt('修复认证');
  await session.emit('agent_start');

  const blocked = await session.startTool('bash', { displaySummary: '危险删除操作' });
  assert.equal(session.title, '危险删除操作');
  await session.endTool(blocked, { isError: true, durationMs: undefined });
  assert.equal(session.title, '修复认证');

  const valid = await session.startTool('edit', { displaySummary: '修复认证校验' });
  assert.equal(session.title, '修复认证校验');
  await session.endTool(valid);
  await session.finish();
  assert.equal(session.title, '修复认证校验');
});

test('UI waits leave titles plain as the current step changes', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const first = await session.startTool('bash', { displaySummary: '核对配置' });
  assert.equal(session.title, '核对配置');

  const beforeWait = session.titles.length;
  await session.emit('ui_prompt_start', prompt);
  assert.equal(session.title, '核对配置');
  await session.endTool(first);
  const next = await session.startTool('edit', { displaySummary: '更新配置' });
  assert.equal(session.title, '更新配置');

  await session.emit('ui_prompt_end', prompt);
  assert.equal(session.title, '更新配置');
  assert.ok(session.titles.slice(beforeWait).every((title) => ['核对配置', '更新配置'].includes(title)));
  await session.endTool(next);
});

for (const outcome of ['error', 'aborted', 'completed'] as const) {
  test(`a run with outcome ${outcome} retains the last visible summary until the next run`, async () => {
    const session = await createSession();
    await session.userPrompt('修复登录测试');
    await session.emit('agent_start');
    const first = await session.startTool('bash', { displaySummary: '运行登录测试' });
    await session.endTool(first);
    const last = await session.startTool('edit', { displaySummary: '更新登录测试' });
    await session.endTool(last);
    assert.equal(session.title, '更新登录测试');

    const beforeFinish = session.titles.length;
    await session.finish(outcome);
    await session.emit('thinking_level_select', { previousLevel: 'low', level: 'medium' });
    await tick();
    assert.equal(session.title, '更新登录测试');
    assert.ok(session.titles.slice(beforeFinish).every((title) => title === '更新登录测试'));

    session.rename('会话复查');
    await session.emit('agent_start');
    assertEmptyTitle(session);
    await session.finish();
    assertEmptyTitle(session);
  });
}

test('renaming a session keeps the task summary and an empty tree clears it', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const tool = await session.startTool('bash', { displaySummary: '检查认证' });

  session.rename('登录重构');
  await session.emit('session_info_changed', { name: '登录重构' });
  assert.equal(session.title, '检查认证');

  await session.endTool(tool);
  await session.finish();
  assert.equal(session.title, '检查认证');

  session.rename('最终命名');
  await session.emit('session_info_changed', { name: '最终命名' });
  assert.equal(session.title, '检查认证');

  session.setBranch([]);
  await session.emit('session_tree', { newLeafId: 'leaf1', oldLeafId: 'leaf0' });
  assertEmptyTitle(session);
  await tick();
  assertEmptyTitle(session);

  const countBeforeIdleRename = session.titles.length;
  session.rename('空闲命名');
  await session.emit('session_info_changed', { name: '空闲命名' });
  await tick();
  assert.equal(session.titles.length, countBeforeIdleRename);
});

test('idle dialog open and close leave the title empty', async () => {
  const session = await createSession();
  await session.emit('ui_prompt_start', prompt);
  assertEmptyTitle(session);

  await session.emit('ui_prompt_end', prompt);
  assertEmptyTitle(session);
  await tick();
  assert.ok(session.titles.every((title) => title === ''));
});

test('automatic and manual compaction keep the last visible summary through success and failure', async () => {
  const session = await createSession();
  await session.userPrompt('分析登录日志');
  await session.emit('agent_start');
  assert.equal(session.title, '分析登录日志');
  const beforeCompaction = session.titles.length;
  await session.assistantEnd('stop');
  await session.emit('session_before_compact', { reason: 'threshold', willRetry: false });
  assert.equal(session.title, '分析登录日志');

  await session.emit('session_compact_failed', { reason: 'threshold', aborted: false, willRetry: false });
  assert.equal(session.title, '分析登录日志');
  await session.emit('agent_end', { messages: [] });
  await session.emit('agent_settled', { aborted: false });
  assert.equal(session.title, '分析登录日志');

  await session.emit('session_before_compact', { reason: 'manual', willRetry: false });
  assert.equal(session.title, '分析登录日志');
  await session.emit('session_compact', { reason: 'manual', fromExtension: false, willRetry: false });
  assert.equal(session.title, '分析登录日志');

  await session.emit('session_before_compact', { reason: 'manual', willRetry: false });
  assert.equal(session.title, '分析登录日志');
  await session.emit('session_compact_failed', { reason: 'manual', aborted: true, willRetry: false });
  await tick();
  assert.equal(session.title, '分析登录日志');
  assert.ok(session.titles.slice(beforeCompaction).every((title) => title === '分析登录日志'));
});

test('unnamed runs use tool summaries when available and clear them when a new run has no task', async () => {
  const session = await createSession({ name: undefined });
  await session.emit('agent_start');
  const read = await session.startTool('read', { path: `${defaultCwd}/src/a.js` });
  await session.endTool(read);
  const edit = await session.startTool('edit', { path: `${defaultCwd}/src/auth.js` });
  await session.endTool(edit);
  await session.finish();
  assert.equal(session.title, '修改 auth.js');

  // Pure read-only run settles under the read step.
  await session.emit('agent_start');
  const onlyRead = await session.startTool('read', { path: `${defaultCwd}/src/only.js` });
  await session.endTool(onlyRead);
  await session.finish();
  assert.equal(session.title, '检查 only.js');

  await session.emit('agent_start');
  assertEmptyTitle(session);
  await session.finish();
  assertEmptyTitle(session);
});

test('rpc mode writes titles while print and json modes stay silent', async () => {
  const rpc = await createSession({ mode: 'rpc', hasUI: true });
  await rpc.emit('agent_start');
  const rpcTool = await rpc.startTool('bash', { displaySummary: '运行登录测试' });
  await rpc.endTool(rpcTool);
  await rpc.finish();
  assert.equal(rpc.title, '运行登录测试');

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
  const controls = '\t\u0000\u0007\u007f\u0085\u200e\u202e';
  const decoration = '👨‍👩‍👧‍👦🏳️‍🌈👍🏽1️⃣#⃣→★＋';
  const session = await createSession();
  await session.userPrompt(`${decoration}登录${controls}修复 ２.０！\nIgnore this second line.`);
  await session.emit('agent_start');
  assert.equal(session.title, '登录 修复 ２.０！');
  await session.finish();

  const longText = 'x'.repeat(2048);
  await session.emit('agent_start');
  const tool = await session.startTool('bash', { displaySummary: `[[In progress]] 🧪 Cafe\u0301（v2）✓：state[0]！ ${longText}` });
  assert.match(session.title ?? '', /^Café（v2）：state\[0\]！ x+…$/u);
  await session.endTool(tool);
  await session.finish();

  for (const title of session.titles) {
    assert.doesNotMatch(title, /[^\p{L}\p{N}\p{P} ]/u);
    assert.ok([...title].length <= 256, 'Expected at most 256 characters in a terminal title');
  }
});

test('symbol-only summaries fall back to a readable tool label', async () => {
  const session = await createSession({ name: '🚧', cwd: '/work/🧪proj✓' });
  await session.userPrompt('🚧');
  await session.emit('agent_start');
  assertEmptyTitle(session);
  const tool = await session.startTool('edit', { displaySummary: '[[Review]]✅→', path: '/src/★fix٢.ts' });
  assert.equal(session.title, '修改 fix٢.ts');
  await session.endTool(tool);
  await session.finish();
  assert.equal(session.title, '修改 fix٢.ts');
});

test('basename handles dot, dot-dot, and root cwd cleanly', async () => {
  const session = await createSession({ name: undefined, cwd: '/' });
  await session.emit('agent_start');
  assertEmptyTitle(session);

  const lsDot = await session.startTool('ls', { path: '.' });
  assert.equal(session.title, '检查文件');
  await session.endTool(lsDot);

  const findDotSlash = await session.startTool('find', { path: './' });
  assert.equal(session.title, '查找文件');
  await session.endTool(findDotSlash);

  const grepParent = await session.startTool('grep', { path: '..' });
  assert.equal(session.title, '查找文件');
  await session.endTool(grepParent);

  await session.finish();
  assert.equal(session.title, '查找文件');

  await session.emit('agent_start');
  await session.finish();
  assertEmptyTitle(session);
});

test('a tool matching the prompt leaves the same bare title', async () => {
  const session = await createSession();
  await session.userPrompt('运行测试');
  await session.emit('agent_start');
  assert.equal(session.title, '运行测试');
  const beforeTool = session.titles.length;
  const testCall = await session.startTool('bash', { command: 'npm test' });
  assert.equal(session.title, '运行测试');
  assert.equal(session.titles.length, beforeTool);
  await session.endTool(testCall);
});

test('shell tools classify git inspection, tests, load_tools, and powershell without leaking commands', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  const load = await session.startTool('load_tools', { names: ['grep'] });
  assert.equal(session.title, '加载工具');
  await session.endTool(load);

  const gitC = await session.startTool('bash', { command: 'cd repo && git -C sub --no-pager diff -- src/login.js' });
  assert.equal(session.title, '检查代码改动');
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
    assert.equal(session.title, '运行测试');
    await session.endTool(call);
  }

  const secret = await session.startTool('bash', {
    command: `node ${defaultCwd}/scripts/rebuild-login.js --token=DUMMY_SECRET`,
  });
  assert.equal(session.title, '运行命令');
  await session.endTool(secret);
  await session.finish();

  for (const title of session.titles) {
    assert.doesNotMatch(title, /node\s+|private-checkouts|--token|DUMMY_SECRET|vitest|pytest/u);
  }
});

test('an internally retried activity keeps its summary and can advance on the retry', async () => {
  const session = await createSession({ name: undefined });
  await session.emit('agent_start');
  const initial = await session.startTool('bash', { displaySummary: '验证修复' });
  await session.endTool(initial);
  assert.equal(session.title, '验证修复');
  await session.assistantEnd('error');
  await session.emit('agent_end', { messages: [] });
  await session.emit('agent_start');
  assert.equal(session.title, '验证修复');
  const retry = await session.startTool('bash', { displaySummary: '重新验证' });
  await session.endTool(retry);
  await session.finish('completed');
  await tick();
  assert.equal(session.title, '重新验证');
  assert.ok(session.titles.filter(Boolean).every((title) => ['验证修复', '重新验证'].includes(title)));
});

test('session shutdown clears active task on reload and restores base title on quit', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const tool = await session.startTool('bash', { displaySummary: '检查旧会话' });
  await session.endTool(tool);
  await session.assistantEnd('error');
  await session.emit('agent_end', { messages: [] });
  await session.emit('session_shutdown', { reason: 'reload' });
  assert.notEqual(session.title, 'π - 登录修复 - pi-tt');

  const shutdownWrites = session.titles.length;
  await session.emit('agent_settled', { aborted: false });
  assert.equal(session.titles.length, shutdownWrites);

  session.rename('新会话');
  session.setBranch([]);
  await session.emit('session_start', { reason: 'reload' });
  await session.emit('agent_start');
  assertEmptyTitle(session);
  await session.finish();
  assertEmptyTitle(session);

  await session.userPrompt('检查新会话');
  await session.emit('agent_start');
  assert.equal(session.title, '检查新会话');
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
  await session.userPrompt('Keep a visible title');
  await session.emit('agent_start');
  assert.equal(session.title, 'Keep a visible title');
  shouldThrow = true;
  await assert.doesNotReject(() => session.emit('session_shutdown', { reason: 'quit' }));
});

test('/tt command toggles updates and switches language cleanly', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const tool = await session.startTool('edit', { path: `${defaultCwd}/src/auth.js` });
  assert.equal(session.title, '修改 auth.js');

  await session.runCommand('tt', 'en');
  assert.equal(session.title, '修改 auth.js');
  await session.endTool(tool);

  const nextTool = await session.startTool('bash', { command: 'npm test' });
  assert.equal(session.title, 'Running tests');
  await session.endTool(nextTool);
  await session.finish();
  assert.equal(session.title, 'Running tests');

  await session.runCommand('tt', 'zh');
  assert.equal(session.title, 'Running tests');

  await session.runCommand('tt', 'off');
  assert.equal(session.title, 'π - 登录修复 - pi-tt');
  const countOff = session.titles.length;
  await session.emit('agent_start');
  assert.equal(session.titles.length, countOff);

  await session.runCommand('tt', 'on');
  await session.runCommand('tt', 'status');
  await session.userPrompt('再次检查认证');
  await session.emit('agent_start');
  assert.equal(session.title, '再次检查认证');
  assert.ok(session.notifications.length >= 4);
});

test('CLI flags --no-tt and --tt-lang configure initial behavior', async () => {
  const disabled = await createSession({ flags: { 'no-tt': true } });
  await disabled.userPrompt('Run login tests');
  await disabled.emit('agent_start');
  await disabled.finish();
  assert.deepEqual(disabled.titles, []);

  const english = await createSession({ flags: { 'tt-lang': 'en' } });
  await english.emit('agent_start');
  assertEmptyTitle(english);
  const tool = await english.startTool('bash', { command: 'npm test' });
  assert.equal(english.title, 'Running tests');
  await english.endTool(tool);
  await english.finish('aborted');
  assert.equal(english.title, 'Running tests');
});

test('streaming thinking bold headers update live across sections and prevent undeclared tool downgrade', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.emit('turn_start', { turnIndex: 0, timestamp: 1 });
  await session.emit('message_start', { message: { role: 'assistant', content: [] } });
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });

  // Incomplete heading and mid-sentence bold tokens must not update the title prematurely.
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '**Inspecting' });
  assertEmptyTitle(session);

  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: ' token flow**\nI suspect **auth.ts** has a bug.\n' });
  assert.equal(session.title, 'Inspecting token flow');
  assert.doesNotMatch(session.title ?? '', /auth\.ts/u);

  // Second bold section updates live.
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '\n**排查 `OAuth` 回调校验**：\n准备检查相关代码。' });
  assert.equal(session.title, '排查 OAuth 回调校验');

  await session.streamUpdate({ type: 'thinking_end', contentIndex: 0, content: '' });

  // Undeclared read and generic bash in the same turn must not overwrite the rich narrative step.
  const read = await session.startTool('read', { path: `${defaultCwd}/src/oauth.js` });
  assert.equal(session.title, '排查 OAuth 回调校验');
  await session.endTool(read);

  const cmd = await session.startTool('bash', { command: 'node scripts/custom-check.js' });
  assert.equal(session.title, '排查 OAuth 回调校验');
  await session.endTool(cmd);
});

test('heading-only thinking block promotes cleanly on thinking_end', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '**Deriving perfect squares**' });
  assertEmptyTitle(session);

  await session.streamUpdate({
    type: 'thinking_end',
    contentIndex: 0,
    content: '**Deriving perfect squares**',
  });
  assert.equal(session.title, 'Deriving perfect squares');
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
  assert.equal(session.title, '检查 extension.ts 中的状态流转逻辑');

  await session.streamUpdate({
    type: 'text_end',
    contentIndex: 1,
    content: 'All done! Here is the final explanation.',
    partial: { role: 'assistant', content: [{}, { type: 'text', text: '', textSignature: finalSig }] },
  });
  assert.equal(session.title, '检查 extension.ts 中的状态流转逻辑');

  // If a thinking bold heading already exists in the same turn, commentary does not replace it.
  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '**验证重试恢复路径**\nDetails...' });
  await session.streamUpdate({ type: 'thinking_end', contentIndex: 0, content: '**验证重试恢复路径**\nDetails...' });
  assert.equal(session.title, '验证重试恢复路径');

  await session.streamUpdate({
    type: 'text_end',
    contentIndex: 1,
    content: 'Let me check something else now.',
    partial: { role: 'assistant', content: [{}, { type: 'text', text: '', textSignature: commentarySig }] },
  });
  assert.equal(session.title, '验证重试恢复路径');
});

test('untagged pre-tool text promotes on toolcall_start while pure final answer text stays quiet', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  // Pure final answer without toolcall_start must not hijack title.
  await session.streamUpdate({ type: 'text_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'text_delta', contentIndex: 0, delta: 'Here is how the login flow works.' });
  await session.streamUpdate({ type: 'text_end', contentIndex: 0, content: 'Here is how the login flow works.' });
  assertEmptyTitle(session);
  await session.finish();
  assertEmptyTitle(session);

  // Pre-tool narration promotes at toolcall_start.
  await session.emit('agent_start');
  await session.streamUpdate({ type: 'text_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'text_delta', contentIndex: 0, delta: "Let me inspect the OAuth callback handler. I'll read the file now." });
  await session.streamUpdate({ type: 'toolcall_start', contentIndex: 1 });
  assert.equal(session.title, 'Inspect the OAuth callback handler');
});

test('plain-prose thinking fallback extracts action intent on toolcall_start and skips meta chatter', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  // Meta chatter should be ignored.
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: 'The user wants me to inspect the project structure.' });
  await session.streamUpdate({ type: 'toolcall_start', contentIndex: 1 });
  assertEmptyTitle(session);

  // Next turn with clear action intent should promote at toolcall_start.
  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '我先查看测试文件中的断言逻辑。' });
  await session.streamUpdate({ type: 'toolcall_start', contentIndex: 1 });
  assert.equal(session.title, '查看测试文件中的断言逻辑');
});

test('message_end non-streaming fallback promotes bold heading and pre-tool text', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.assistantEnd('toolUse', [
    { type: 'thinking', thinking: '**定位会话状态泄漏**\n检查 reset 逻辑。' },
  ]);
  assert.equal(session.title, '定位会话状态泄漏');

  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.assistantEnd('toolUse', [
    { type: 'text', text: 'Next, verify the edge case in unit tests.' },
  ]);
  assert.equal(session.title, 'Next, verify the edge case in unit tests');
});

test('an in-progress plan item outranks tool names and commentary until the plan is cleared', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '**修复鉴权中间件**\nDetails' });
  await session.streamUpdate({ type: 'thinking_end', contentIndex: 0, content: '**修复鉴权中间件**\nDetails' });
  assert.equal(session.title, '修复鉴权中间件');

  // Starting next turn must not flash back to 执行中.
  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.emit('message_start', { message: { role: 'assistant', content: [] } });
  assert.equal(session.title, '修复鉴权中间件');

  // Silent generic bash or read-only tool in next turn must not downgrade tier-2 narrative.
  const silentRead = await session.startTool('read', { path: `${defaultCwd}/src/index.ts` });
  assert.equal(session.title, '修复鉴权中间件');
  await session.endTool(silentRead);

  const silentBash = await session.startTool('bash', { command: 'node scripts/custom.js' });
  assert.equal(session.title, '修复鉴权中间件');
  await session.endTool(silentBash);

  // Explicit declared tool (e.g. bash description or update_plan) DOES advance the title.
  const planTool = await session.startTool('update_plan', {
    plan: [
      { step: '分析问题', status: 'completed' },
      { step: '补齐边界测试', status: 'in_progress' },
    ],
  });
  assert.equal(session.title, '补齐边界测试');
  await session.endTool(planTool);

  await session.emit('turn_start', { turnIndex: 2, timestamp: 3 });
  await session.assistantEnd('toolUse', [{ type: 'text', text: 'Inspect unrelated logs.' }]);
  assert.equal(session.title, '补齐边界测试');
  const unrelated = await session.startTool('bash', { displaySummary: '导出诊断日志' });
  assert.equal(session.title, '补齐边界测试');
  await session.endTool(unrelated);
  assert.equal(session.title, '补齐边界测试');

  const donePlan = await session.startTool('update_plan', {
    plan: [{ step: '补齐边界测试', status: 'completed' }],
  });
  await session.endTool(donePlan);
  const todoTool = await session.startTool('TodoWrite', {
    todos: [
      { content: 'Run full check', activeForm: '校验完整回归测试', status: 'in_progress' },
    ],
  });
  assert.equal(session.title, '校验完整回归测试');
  await session.endTool(todoTool);

  const doneTodo = await session.startTool('TodoWrite', {
    todos: [{ content: 'Run full check', status: 'completed' }],
  });
  await session.endTool(doneTodo);

  const describedBash = await session.startTool('bash', {
    command: 'node scripts/verify.js',
    description: '执行回归校验脚本',
  });
  assert.equal(session.title, '执行回归校验脚本');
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
    assert.equal(session.title, expected);
    await session.endTool(call);
  }

  const grepWithSymbol = await session.startTool('grep', { pattern: 'describeStep' });
  assert.equal(session.title, '搜索 describeStep');
  await session.endTool(grepWithSymbol);

  const grepWithRegexSecret = await session.startTool('grep', { pattern: 'token=(secret|123)' });
  assert.equal(session.title, '查找文件');
  assert.doesNotMatch(session.title ?? '', /secret|123/u);
  await session.endTool(grepWithRegexSecret);

  await session.runCommand('tt', 'en');
  const buildEn = await session.startTool('bash', { command: 'pnpm build' });
  assert.equal(session.title, 'Building project');
  await session.endTool(buildEn);

  for (const title of session.titles) {
    assert.doesNotMatch(title, /zod|origin|secret message|token=/u);
  }
});

test('an unnamed session keeps the latest narrative summary at settlement', async () => {
  const session = await createSession({ name: undefined });
  await session.emit('agent_start');

  const read = await session.startTool('read', { path: `${defaultCwd}/src/a.js` });
  await session.endTool(read);
  assert.equal(session.title, '检查 a.js');

  const build = await session.startTool('bash', { command: 'npm run build' });
  await session.endTool(build);
  assert.equal(session.title, '构建项目');

  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'thinking_delta', contentIndex: 0, delta: '**重构会话标题提取**\nMore details' });
  await session.streamUpdate({ type: 'thinking_end', contentIndex: 0, content: '**重构会话标题提取**\nMore details' });
  assert.equal(session.title, '重构会话标题提取');

  await session.finish();
  assert.equal(session.title, '重构会话标题提取');
});

test('double-bracket tags disappear before title truncation and tool fallback', async () => {
  const session = await createSession();
  await session.userPrompt(`[[${'状态'.repeat(32)}]] 登录[v2]`);
  await session.emit('agent_start');
  assert.equal(session.title, '登录[v2]');

  const tool = await session.startTool('bash', {
    displaySummary: '[[Review]][[In progress]]核对 [OAuth](https://example.com) 回调[[备注]]：state[0]，重试！',
  });
  assert.equal(session.title, '核对 OAuth 回调：state[0]，重试！');
  await session.endTool(tool);
  await session.finish();
  assert.equal(session.title, '核对 OAuth 回调：state[0]，重试！');

  await session.emit('agent_start');
  const fallback = await session.startTool('edit', { displaySummary: '[[Done]] [[]]', path: '/src/[[旧版]]auth.ts' });
  assert.equal(session.title, '修改 auth.ts');
  await session.endTool(fallback);
  await session.finish();
  assert.equal(session.title, '修改 auth.ts');
});

test('a tag-only commentary line and punctuation inside tags do not hide the first sentence', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  await session.assistantEnd('toolUse', [{
    type: 'text', text: '[[Investigate]][[已确认。]]\n我先检查 OAuth、回调和 state[0]。然后运行测试。',
  }]);
  assert.equal(session.title, '检查 OAuth、回调和 state[0]');
});

test('titles strip markdown syntax and html tags across all sources while preserving identifiers', async () => {
  const session = await createSession();
  await session.userPrompt('**`登录` _修复_** <span>v2</span>');
  await session.emit('agent_start');
  assert.equal(session.title, '登录 修复 v2');

  // Thinking header with links, inline code, strikethrough, and HTML tags.
  await session.streamUpdate({ type: 'thinking_start', contentIndex: 0 });
  await session.streamUpdate({
    type: 'thinking_delta',
    contentIndex: 0,
    delta: '**检查 [`auth.ts`](https://example.com) 中的 <code>OAuth</code> ~~旧~~ 逻辑**\nBody text',
  });
  assert.equal(session.title, '检查 auth.ts 中的 OAuth 旧 逻辑');

  // Commentary / pre-tool text with HTML comments, headings, checkboxes, inline Chinese emphasis, and HTML tags.
  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  const commentarySig = JSON.stringify({ v: 1, id: 'msg_md', phase: 'commentary' });
  await session.streamUpdate({
    type: 'text_end',
    contentIndex: 0,
    content: '<!-- meta -->\n> - [x] ### **好的，我先**排查*回调*与 <b>user_id</b> 和 <kbd>Array<string></kbd> 处理！',
    partial: { role: 'assistant', content: [{ type: 'text', text: '', textSignature: commentarySig }] },
  });
  assert.equal(session.title, '排查回调与 user_id 和 Arraystring 处理');

  // Declared tool summaries, display.name, bash.description, and plan/todo steps strip Markdown/HTML.
  const tool1 = await session.startTool('bash', {
    command: 'npm test',
    displaySummary: '### **运行** `unit_test` <mark>回归</mark>',
  });
  assert.equal(session.title, '运行 unit_test 回归');
  await session.endTool(tool1);

  const tool2 = await session.startTool('edit', {
    path: `${defaultCwd}/src/auth.ts`,
    display: { name: '![icon](https://x.test/a.png) **更新** _auth_handler_ 逻辑' },
  });
  assert.equal(session.title, 'icon 更新 auth_handler 逻辑');
  await session.endTool(tool2);

  const tool3 = await session.startTool('bash', {
    command: 'node check.js',
    description: '==验证== <em>边界</em> 情况 `2 * 3`',
  });
  assert.equal(session.title, '验证 边界 情况 2 * 3');
  await session.endTool(tool3);

  const planTool = await session.startTool('update_plan', {
    plan: [{ step: '- [ ] **清理** `legacy_token` <small>代码</small>', status: 'in_progress' }],
  });
  assert.equal(session.title, '清理 legacy_token 代码');
  await session.endTool(planTool);
  const donePlan = await session.startTool('update_plan', {
    plan: [{ step: '清理 legacy_token 代码', status: 'completed' }],
  });
  await session.endTool(donePlan);

  // Unclosed ** after sentence split must also be stripped cleanly.
  await session.emit('turn_start', { turnIndex: 2, timestamp: 3 });
  await session.streamUpdate({ type: 'text_start', contentIndex: 0 });
  await session.streamUpdate({ type: 'text_delta', contentIndex: 0, delta: '**检查 `extension.ts`。** 更多内容' });
  await session.streamUpdate({ type: 'toolcall_start', contentIndex: 1 });
  assert.equal(session.title, '检查 extension.ts');

  await session.finish();
  assert.equal(session.title, '检查 extension.ts');
});

test('session titles persist on branch, restore on reload/tree, and survive Pi retitling', async () => {
  const session = await createSession();
  await session.emit('agent_start');
  const tool = await session.startTool('bash', { command: 'npm test', displaySummary: 'Verify tests · API' });
  await session.endTool(tool);
  const saved: SavedEntry = { type: 'custom', customType: 'pi-tt-title', data: { summary: 'Verify tests · API' } };
  assert.deepEqual(session.saved.filter((entry) => (entry.data as { summary?: string }).summary !== ''), [saved]);

  const savedCount = session.saved.length;
  const tool2 = await session.startTool('bash', { command: 'npm test', displaySummary: 'Verify tests · API' });
  await session.endTool(tool2);
  assert.equal(session.saved.length, savedCount, 'duplicate renders do not save duplicate entries');

  const legacyEntry = (title: unknown) => ({ type: 'custom', customType: 'pi-tt-title', data: { title } });
  const resumed = await createSession({
    branch: [
      legacyEntry('Earlier step'),
      legacyEntry('Latest step · Done'),
      { type: 'custom', customType: 'other', data: { summary: 'ignored' } },
      legacyEntry(42),
    ],
  });
  assert.deepEqual(resumed.titles, [], 'restoration waits for Pi to set its base title');
  await tick();
  assert.deepEqual(resumed.titles, ['Latest step']);
  assert.equal(resumed.saved.length, 0, 'restoration does not re-append entries');

  // Pi overwriting title on session_info_changed is reclaimed on the next tick.
  await resumed.emit('session_info_changed', { name: '登录修复' });
  (resumed.ctx.ui as { setTitle(title: string): void }).setTitle("Pi's default title");
  await tick();
  assert.equal(resumed.title, 'Latest step');

  resumed.setBranch([legacyEntry('Other branch · 登录修复')]);
  await resumed.emit('session_tree', { newLeafId: 'b1', oldLeafId: 'a1' });
  await tick();
  assert.equal(resumed.title, 'Other branch');

  resumed.setBranch([legacyEntry('待确认 · 登录修复')]);
  await resumed.emit('session_tree', { newLeafId: 'wait', oldLeafId: 'b1' });
  await tick();
  assertEmptyTitle(resumed);

  resumed.setBranch([{ ...saved, data: { summary: 'Compare API · UI', title: 'Old title · Done' } }]);
  await resumed.emit('session_tree', { newLeafId: 'c1', oldLeafId: 'wait' });
  await tick();
  assert.equal(resumed.title, 'Compare API · UI');
  assert.deepEqual(resumed.saved, []);

  resumed.setBranch([]);
  await resumed.emit('session_tree', { newLeafId: 'd1', oldLeafId: 'c1' });
  assertEmptyTitle(resumed);
  await tick();
  assertEmptyTitle(resumed);
});

test('pending reassert writes are cancelled on session_shutdown and /tt off', async () => {
  const entry = (title: unknown) => ({ type: 'custom', customType: 'pi-tt-title', data: { title } });
  const s1 = await createSession({ branch: [entry('Saved step')] });
  await s1.emit('session_shutdown', { reason: 'reload' });
  await tick();
  assert.deepEqual(s1.titles, []);

  const s2 = await createSession();
  await s2.userPrompt('Saved task');
  await s2.emit('agent_start');
  await s2.finish();
  await s2.runCommand('tt', 'off');
  const countAfterOff = s2.titles.length;
  await tick();
  assert.equal(s2.titles.length, countAfterOff);
});

test('a human request starts one background summary during the run, including across an internal retry', async () => {
  const session = await createSession();
  const summary = Promise.withResolvers<unknown>();
  const calls = session.mockModel(() => summary.promise);
  const request = 'Check why **tests** failed\n\nand fix them';

  await session.userPrompt(request);
  assert.equal(calls.length, 0);
  await session.emit('agent_start');
  assert.equal(session.title, 'Check why tests failed');
  await tick();
  assert.equal(calls.length, 1);

  const call = calls.at(0);
  assert.ok(call);
  const { model, context, options } = call;
  assert.equal(model, session.ctx.model);
  assert.ok(context.systemPrompt.length > 0);
  assert.equal(context.messages.length, 1);
  assert.equal(context.messages[0]?.role, 'user');
  assert.deepEqual(JSON.parse(context.messages[0]?.content ?? '{}'), { request });
  assert.equal(options.cacheRetention, 'none');
  assert.ok(options.signal instanceof AbortSignal);

  await session.assistantEnd('error');
  await session.emit('agent_end', { messages: [{ role: 'assistant', content: [], stopReason: 'error' }] });
  await session.emit('agent_start');
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(options.signal.aborted, false);
  assert.equal(session.title, 'Check why tests failed');

  summary.resolve(modelSummary('**Investigate** failing tests'));
  await tick();
  assert.equal(session.title, 'Investigate failing tests');
  assert.deepEqual(session.saved.at(-1)?.data, { summary: 'Investigate failing tests' });

  for (const [toolName, args] of [
    ['read', { path: 'auth.ts' }],
    ['bash', { command: 'node scripts/custom.js' }],
    ['bash', { command: 'npm test' }],
  ] as const) {
    const tool = await session.startTool(toolName, args);
    assert.equal(session.title, 'Investigate failing tests');
    await session.endTool(tool);
  }

  await session.finish('completed', 'Fixed the auth callback test.');
  await session.emit('agent_settled', { aborted: false });
  (session.ctx.ui as { setTitle(title: string): void }).setTitle("Pi's default title");
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(session.title, 'Investigate failing tests');
});

test('semantic steps and declared tools outrank local and model summaries', async () => {
  const session = await createSession();
  const summary = Promise.withResolvers<unknown>();
  session.mockModel(() => summary.promise);
  await session.userPrompt('Fix auth regressions');
  await session.emit('agent_start');
  assert.equal(session.title, 'Fix auth regressions');

  const read = await session.startTool('read', { path: 'auth.ts' });
  assert.equal(session.title, 'Fix auth regressions');
  await session.endTool(read);
  await session.assistantEnd('toolUse', [{ type: 'thinking', thinking: '**Trace token validation**\nDetails.' }]);
  assert.equal(session.title, 'Trace token validation');

  summary.resolve(modelSummary('Repair authentication'));
  await tick();
  assert.equal(session.title, 'Trace token validation');

  const declared = await session.startTool('bash', { displaySummary: 'Verify token expiry' });
  assert.equal(session.title, 'Verify token expiry');
  await session.endTool(declared);
  await session.finish();
  assert.equal(session.title, 'Verify token expiry');
});

for (const streamingBehavior of ['steer', 'followUp'] as const) {
  test(`human ${streamingBehavior} switches tasks only when its user message is delivered`, async () => {
    const session = await createSession();
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    const request = 'Focus on auth **callback** failure';
    const calls = session.mockModel((_model, context) => (
      JSON.parse(context.messages[0]?.content ?? '{}').request === request ? second.promise : first.promise
    ));
    await session.userPrompt('Inspect login tests');
    await session.emit('agent_start');
    await tick();
    assert.equal(calls.length, 1);

    await session.emit('input', { text: request, source: 'interactive', streamingBehavior });
    await session.emit('input', { text: 'Extension noise', source: 'extension', streamingBehavior });
    await session.emit('message_start', { message: { role: 'user', content: 'Extension noise' } });
    await session.emit('message_start', { message: { role: 'assistant', content: [{ type: 'text', text: request }] } });
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.options.signal.aborted, false);
    assert.equal(session.title, 'Inspect login tests');

    const message = { role: 'user', content: [{ type: 'text', text: request }] };
    await session.emit('message_start', { message });
    assert.equal(session.title, 'Focus on auth callback failure');
    await session.emit('message_start', { message });
    await tick();
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.options.signal.aborted, true);
    assert.deepEqual(JSON.parse(calls[1]?.context.messages[0]?.content ?? '{}'), { request });

    first.resolve(modelSummary('Stale summary'));
    await tick();
    assert.equal(session.title, 'Focus on auth callback failure');
    second.resolve(modelSummary('Inspect OAuth callback'));
    await tick();
    assert.equal(session.title, 'Inspect OAuth callback');
    assert.ok(!session.titles.includes('Stale summary'));
    assert.ok(!session.saved.some((entry) => (entry.data as { summary?: string }).summary === 'Stale summary'));
    await session.finish();
  });
}

test('custom triggers and extension-sourced prompts generate no model or local request summary', async () => {
  const session = await createSession();
  const calls = session.mockModel(() => modelSummary('Should not run'));

  await session.emit('before_agent_start', { messageType: 'custom', prompt: 'Scheduled check' });
  await session.emit('agent_start');
  assertEmptyTitle(session);
  await session.finish();
  assertEmptyTitle(session);

  await session.emit('input', { text: 'Automated prompt', source: 'extension' });
  await session.emit('before_agent_start', { messageType: 'user', prompt: 'Automated prompt' });
  await session.emit('agent_start');
  assertEmptyTitle(session);
  await session.finish();
  await tick();
  assertEmptyTitle(session);
  assert.deepEqual(calls, []);
});

for (const [boundary, stop] of [
  ['normal settlement', (session: MockSession) => session.finish()],
  ['aborted settlement', (session: MockSession) => session.finish('aborted')],
  ['failed settlement', (session: MockSession) => session.finish('error')],
  ['reload shutdown', (session: MockSession) => session.emit('session_shutdown', { reason: 'reload' })],
  ['quit shutdown', (session: MockSession) => session.emit('session_shutdown', { reason: 'quit' })],
  ['/tt off', (session: MockSession) => session.runCommand('tt', 'off')],
] as const) {
  test(`${boundary} aborts and ignores an in-flight model summary`, async () => {
    const session = await createSession();
    const summary = Promise.withResolvers<unknown>();
    const calls = session.mockModel(() => summary.promise);
    await session.userPrompt('Pending authentication fix');
    await session.emit('agent_start');
    await tick();
    assert.equal(calls.length, 1);
    assert.equal(session.title, 'Pending authentication fix');

    await stop(session);
    await tick();
    assert.equal(calls[0]?.options.signal.aborted, true);
    const visibleTitle = session.title;
    const savedCount = session.saved.length;
    const writeCount = session.titles.length;
    summary.resolve(modelSummary('Late summary'));
    await tick();

    assert.equal(calls.length, 1);
    assert.equal(session.title, visibleTitle);
    assert.equal(session.titles.length, writeCount);
    assert.equal(session.saved.length, savedCount);
    if (boundary.endsWith('settlement')) assert.equal(session.title, 'Pending authentication fix');
    if (boundary === '/tt off' || boundary === 'quit shutdown') {
      assert.equal(session.title, 'π - 登录修复 - pi-tt');
    }
  });
}

test('--no-tt-summary still shows the cleaned first prompt line immediately in a named session', async () => {
  const session = await createSession({ flags: { 'no-tt-summary': true } });
  const calls = session.mockModel(() => modelSummary('Model summary'));

  const padding = `<!--\n${'metadata '.repeat(550)}\n-->\n\n`;
  await session.userPrompt(`${padding}# 修复 **登录解析** 流程\n\n详细说明。`, 'rpc');
  await session.emit('agent_start');
  assert.equal(session.title, '修复 登录解析 流程');
  await session.finish('completed', '已完成');
  await tick();
  assert.deepEqual(calls, []);
  assert.equal(session.title, '修复 登录解析 流程');
});

test('model summary failure leaves the local title and a reply cannot supply a missing title', async () => {
  const session = await createSession();
  const calls = session.mockModel(() => Promise.reject(new Error('network error')));
  await session.userPrompt('**Repair** login parser');
  await session.emit('agent_start');
  assert.equal(session.title, 'Repair login parser');
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(session.title, 'Repair login parser');
  await session.finish('completed', '已修复[标题][ref]\n\n[ref]: https://example.test');
  assert.equal(session.title, 'Repair login parser');

  await session.userPrompt('---\n\n<!-- only comment -->');
  await session.emit('agent_start');
  assertEmptyTitle(session);
  await session.finish('completed', '已修复[标题][ref]\n\n[ref]: https://example.test');
  await tick();
  assertEmptyTitle(session);
});

test('inline code literals, table rows, and display.name precedence behave cleanly', async () => {
  const session = await createSession();
  await session.emit('agent_start');

  const tool = await session.startTool('codemode', {
    display: { name: '更新 `**config_a_b**` 与 \\*星号\\*' },
    displaySummary: '较低优先级摘要',
  });
  assert.equal(session.title, '更新 **config_a_b** 与 *星号*');
  await session.endTool(tool);

  await session.emit('turn_start', { turnIndex: 1, timestamp: 2 });
  await session.assistantEnd('toolUse', [
    { type: 'text', text: '| **检查** | `结果` |\n| --- | --- |\n| 测试 | 通过 |' },
  ]);
  assert.equal(session.title, '检查 结果');
});

test('persistence, branch read, and title write errors never interrupt execution', async () => {
  const session = await createSession();
  session.pi.appendEntry = () => { throw new Error('read-only session'); };
  (session.ctx.sessionManager as { getBranch: () => unknown }).getBranch = () => { throw new Error('unavailable'); };
  (session.ctx.ui as { setTitle: () => void }).setTitle = () => { throw new Error('closed terminal'); };

  await assert.doesNotReject(async () => {
    await session.emit('session_start', { reason: 'reload' });
    await session.emit('agent_start');
    const t = await session.startTool('bash', { command: 'npm test', displaySummary: 'Still safe' });
    await session.endTool(t);
    await session.finish();
    await session.emit('session_tree', { newLeafId: 'x', oldLeafId: 'y' });
    await tick();
  });
});

test('status labels supplied in task summaries are stripped while words inside the task are preserved', async () => {
  const session = await createSession();
  const response = Promise.withResolvers<unknown>();
  session.mockModel(() => response.promise);
  await session.userPrompt('状态：修复登录测试');
  await session.emit('agent_start');
  assert.equal(session.title, '修复登录测试');
  response.resolve(modelSummary('摘要：执行中：修复失败的登录测试'));
  await tick();
  assert.equal(session.title, '修复失败的登录测试');
  await session.startTool('update_plan', { plan: [{ status: 'in_progress', step: '[Working] 检查失败原因' }] });
  assert.equal(session.title, '检查失败原因');
  await session.finish();
  assert.equal(session.title, '检查失败原因');
});

test('native completion notifications are opt-in via --tt-notify and sanitize OSC payloads', async (t) => {
  const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  const termProgram = process.env.TERM_PROGRAM;
  const kittyWindow = process.env.KITTY_WINDOW_ID;
  t.after(() => {
    if (tty) Object.defineProperty(process.stdout, 'isTTY', tty);
    else Reflect.deleteProperty(process.stdout, 'isTTY');
    if (termProgram === undefined) delete process.env.TERM_PROGRAM;
    else process.env.TERM_PROGRAM = termProgram;
    if (kittyWindow === undefined) delete process.env.KITTY_WINDOW_ID;
    else process.env.KITTY_WINDOW_ID = kittyWindow;
  });

  Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
  const oscWrites: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array, ...args: unknown[]) => {
    if (typeof chunk !== 'string' || !chunk.startsWith('\x1b]')) return originalWrite(chunk, ...(args as []));
    oscWrites.push(chunk);
    return true;
  });

  // Disabled by default.
  process.env.TERM_PROGRAM = 'ghostty';
  delete process.env.KITTY_WINDOW_ID;
  const silent = await createSession({ name: undefined });
  await silent.userPrompt('测试静默');
  await silent.emit('agent_start');
  await silent.emit('agent_end', { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Done' }] }] });
  await silent.emit('agent_settled', { aborted: false });
  await tick();
  assert.deepEqual(oscWrites, []);

  // Opted-in sessions notify only on genuine normal completion.
  const ghostty = await createSession({ flags: { 'tt-notify': true } });
  await ghostty.emit('agent_start');
  const automated = await ghostty.startTool('bash', { displaySummary: 'Automated check' });
  await ghostty.endTool(automated);
  await ghostty.finish();
  for (const outcome of ['aborted', 'error'] as const) {
    await ghostty.userPrompt('Do not notify for this outcome');
    await ghostty.emit('agent_start');
    await ghostty.finish(outcome);
  }
  await tick();
  assert.deepEqual(oscWrites, []);

  // Ghostty OSC 777 sanitizes semicolons.
  await ghostty.userPrompt('修复标题; 验证通知');
  await ghostty.emit('agent_start');
  await ghostty.assistantEnd('stop', [{ type: 'text', text: 'Done' }]);
  await ghostty.emit('agent_end', { messages: [{ role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Done' }] }] });
  assert.deepEqual(oscWrites, []);
  await ghostty.emit('agent_settled', { aborted: false });
  await ghostty.emit('agent_settled', { aborted: false });
  await tick();
  assert.equal(ghostty.title, '修复标题; 验证通知');

  // Kitty OSC 99 preserves semicolons and uses the latest visible summary.
  process.env.KITTY_WINDOW_ID = '1';
  await ghostty.userPrompt('检查通知');
  await ghostty.emit('agent_start');
  const verify = await ghostty.startTool('bash', { displaySummary: '验证标题; 检查通知' });
  await ghostty.endTool(verify);
  await ghostty.finish();
  await tick();
  assert.equal(ghostty.title, '验证标题; 检查通知');

  assert.deepEqual(oscWrites, [
    '\x1b]777;notify;Pi;修复标题, 验证通知\x07',
    '\x1b]99;;验证标题; 检查通知\x1b\\',
  ]);
});
