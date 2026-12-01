import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent';

type Locale = 'zh' | 'en';
type RunOutcome = 'completed' | 'aborted' | 'error';
type ResultKey = '' | RunOutcome;
type FileAction = readonly [verb: string, group: string, substantive: boolean];

interface MessageBundle {
  readonly working: string;
  readonly waiting: string;
  readonly compacting: string;
  readonly completed: string;
  readonly aborted: string;
  readonly error: string;
  readonly gitInspect: string;
  readonly runTest: string;
  readonly runCommand: string;
  readonly loadTools: string;
  readonly fallbackTool: string;
  readonly runPrefix: string;
  readonly fileActions: ReadonlyMap<string, FileAction>;
}

interface StepInfo {
  label: string;
  readonly group: string;
  readonly declared?: boolean;
  readonly substantive: boolean;
}

interface FirstStepSnapshot {
  readonly label: string;
  readonly callId: string;
  readonly substantive: boolean;
}

interface ActiveCallEntry {
  readonly step: StepInfo;
  readonly prevStep: StepInfo | undefined;
  readonly prevFirstStep: FirstStepSnapshot;
  readonly updatedTitle: boolean;
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const MESSAGES = {
  zh: {
    working: '执行中',
    waiting: '待确认',
    compacting: '压缩上下文',
    completed: '已完成',
    aborted: '已中断',
    error: '失败',
    gitInspect: '检查代码改动',
    runTest: '运行测试',
    runCommand: '运行命令',
    loadTools: '加载工具',
    fallbackTool: '工具',
    runPrefix: '运行',
    fileActions: new Map<string, FileAction>([
      ['read', ['检查', '检查文件', false]],
      ['ls', ['检查', '检查文件', false]],
      ['find', ['查找', '查找文件', false]],
      ['grep', ['搜索', '查找文件', false]],
      ['edit', ['修改', '修改文件', true]],
      ['write', ['写入', '修改文件', true]],
    ]),
  },
  en: {
    working: 'Working',
    waiting: 'Waiting',
    compacting: 'Compacting context',
    completed: 'Done',
    aborted: 'Aborted',
    error: 'Failed',
    gitInspect: 'Inspecting git changes',
    runTest: 'Running tests',
    runCommand: 'Running command',
    loadTools: 'Loading tools',
    fallbackTool: 'tool',
    runPrefix: 'Running',
    fileActions: new Map<string, FileAction>([
      ['read', ['Reading', 'Reading files', false]],
      ['ls', ['Inspecting', 'Reading files', false]],
      ['find', ['Finding', 'Searching files', false]],
      ['grep', ['Searching', 'Searching files', false]],
      ['edit', ['Editing', 'Editing files', true]],
      ['write', ['Writing', 'Editing files', true]],
    ]),
  },
} satisfies Record<Locale, MessageBundle>;

const CD_PREFIX_RE = /^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*/u;
const ENV_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]*)\s+/u;
const GIT_INSPECT_RE =
  /^git(?:\s+(?:-C\s+(?:"[^"]*"|'[^']*'|\S+)|--no-pager|--git-dir=\S+|--work-tree=\S+))*\s+(?:diff|status|show|log)\b/u;
const TEST_COMMAND_RE =
  /^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test(?:[:\s-]|$)|node\s+--test(?:\s|$)|(?:npx|pnpx|bunx)\s+(?:vitest|jest|mocha|ava|tap|playwright|cypress)(?:\s|$)|(?:vitest|jest|pytest|mocha|ava|rspec|ctest)(?:\s|$)|(?:cargo|go|make|dotnet|mvn|gradle|\.\/gradlew|mix)\s+test(?:\s|$)|zig\s+build\s+test(?:\s|$)|(?:python3?|uv\s+run|poetry\s+run)\s+(?:-m\s+)?(?:pytest|unittest)(?:\s|$))/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeLang(value: unknown): Locale | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'zh' || normalized.startsWith('zh-') || normalized.startsWith('zh_')) return 'zh';
  if (normalized === 'en' || normalized.startsWith('en-') || normalized.startsWith('en_')) return 'en';
  return undefined;
}

function shortText(value: unknown, limit = 48): string {
  if (typeof value !== 'string') return '';
  const text = stripVTControlCharacters(value)
    .replace(/[\p{Cc}\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069\ufeff]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  const segments = Array.from(graphemeSegmenter.segment(text), ({ segment }) => segment);
  return segments.length <= limit ? text : `${segments.slice(0, limit - 1).join('').trimEnd()}…`;
}

function basename(value: unknown): string {
  if (typeof value !== 'string') return '';
  const name = path.win32.basename(value);
  if (!name || name === '.' || name === '..') return '';
  return shortText(name, 30);
}

function normalizeShellCommand(raw: string): string {
  let command = raw.trimStart();
  while (command) {
    const afterCd = command.replace(CD_PREFIX_RE, '');
    if (afterCd !== command) {
      command = afterCd.trimStart();
      continue;
    }
    const afterEnv = command.replace(ENV_PREFIX_RE, '');
    if (afterEnv !== command) {
      command = afterEnv.trimStart();
      continue;
    }
    break;
  }
  return command;
}

function describeStep(name: string, args: unknown, msg: MessageBundle): StepInfo | undefined {
  const record = isRecord(args) ? args : undefined;
  const display = isRecord(record?.display) ? record.display : undefined;
  const declared =
    shortText(record?.displaySummary) ||
    shortText(display?.name) ||
    (name === 'Agent' ? shortText(record?.description) : '');
  const action = msg.fileActions.get(name);
  if (declared) return { label: declared, group: action?.[1] ?? name, declared: true, substantive: true };
  if (action) {
    const subject = basename(record?.path);
    const [verb, group, substantive] = action;
    return { label: subject ? `${verb} ${subject}` : group, group, substantive };
  }
  // Unlabelled wrappers emit their own child execution events.
  if (name === 'codemode' || name === 'multi_tool_use.parallel') return undefined;
  if (name === 'load_tools') return { label: msg.loadTools, group: msg.loadTools, substantive: false };
  if (name === 'bash' || name === 'powershell') {
    const command = normalizeShellCommand(typeof record?.command === 'string' ? record.command : '');
    if (GIT_INSPECT_RE.test(command)) return { label: msg.gitInspect, group: msg.gitInspect, substantive: false };
    const label = TEST_COMMAND_RE.test(command) ? msg.runTest : msg.runCommand;
    return { label, group: label, substantive: true };
  }
  const label = `${msg.runPrefix} ${shortText(name, 32) || msg.fallbackTool}`;
  return { label, group: label, substantive: true };
}

export default function install(pi: ExtensionAPI): void {
  let enabled = process.env.PI_TT !== '0';
  let lang: Locale = normalizeLang(process.env.PI_TT_LANG) ?? 'zh';
  const appTitle = shortText(process.env.PI_TT_APP_TITLE, 16) || 'π';

  let running = false;
  let waiting = false;
  let compacting = false;
  let runOutcome: RunOutcome = 'completed';
  let resultKey: ResultKey = '';
  let firstStep = '';
  let firstStepCallId = '';
  let firstStepSubstantive = false;
  let step: StepInfo | undefined;
  let lastTitle = '';
  const activeCalls = new Map<string, ActiveCallEntry>();
  const namedCalls = new Set<string>();

  const canRender = (ctx: ExtensionContext | undefined): ctx is ExtensionContext => Boolean(enabled && ctx?.hasUI);

  function defaultTitle(ctx: ExtensionContext): string {
    const project = basename(ctx.cwd) || 'Pi';
    const name = shortText(pi.getSessionName(), 32);
    return name ? `${appTitle} - ${name} - ${project}` : `${appTitle} - ${project}`;
  }

  function render(ctx: ExtensionContext, force = false): void {
    if (!canRender(ctx)) return;
    const msg = MESSAGES[lang];
    const project = basename(ctx.cwd) || 'Pi';
    const name = shortText(pi.getSessionName(), 32);
    const task = name || firstStep || project;
    let title: string;
    if (waiting) title = `${msg.waiting} · ${task}`;
    else if (compacting) title = msg.compacting === task ? msg.compacting : `${msg.compacting} · ${task}`;
    else if (resultKey) title = `${task} · ${msg[resultKey]}`;
    else if (running) {
      const activity = step?.label || msg.working;
      const context = name || project;
      title = activity === context ? activity : `${activity} · ${context}`;
    } else if (lastTitle) {
      // A dialog opened and closed outside an agent run, or stale status was cleared.
      ctx.ui.setTitle(defaultTitle(ctx));
      lastTitle = '';
      return;
    } else return;
    if (force || title !== lastTitle) ctx.ui.setTitle(title);
    lastTitle = title;
  }

  function reset(): void {
    running = false;
    waiting = false;
    compacting = false;
    runOutcome = 'completed';
    resultKey = '';
    firstStep = '';
    firstStepCallId = '';
    firstStepSubstantive = false;
    step = undefined;
    lastTitle = '';
    activeCalls.clear();
    namedCalls.clear();
  }

  if (typeof pi.registerFlag === 'function') {
    pi.registerFlag('no-tt', {
      description: 'Disable pi-tt terminal title updates',
      type: 'boolean',
      default: false,
    });
    pi.registerFlag('tt-lang', {
      description: 'Language for pi-tt titles (zh or en)',
      type: 'string',
    });
  }

  if (typeof pi.registerCommand === 'function') {
    pi.registerCommand('tt', {
      description: 'Control terminal title status (on | off | zh | en | status)',
      handler: async (args, ctx) => {
        const sub = args.trim().toLowerCase();
        if (sub === 'off') {
          enabled = false;
          if (ctx?.hasUI && lastTitle) {
            ctx.ui.setTitle(defaultTitle(ctx));
            lastTitle = '';
          }
          ctx?.ui?.notify?.(lang === 'en' ? 'pi-tt disabled' : 'pi-tt 已关闭', 'info');
          return;
        }
        if (sub === 'on') {
          enabled = true;
          if (ctx?.hasUI && (running || waiting || compacting || resultKey)) render(ctx, true);
          ctx?.ui?.notify?.(lang === 'en' ? 'pi-tt enabled' : 'pi-tt 已开启', 'info');
          return;
        }
        const nextLang = normalizeLang(sub);
        if (nextLang) {
          lang = nextLang;
          if (ctx?.hasUI && (running || waiting || compacting || resultKey)) render(ctx, true);
          ctx?.ui?.notify?.(nextLang === 'en' ? 'pi-tt language: en' : 'pi-tt 语言：zh', 'info');
          return;
        }
        if (!sub || sub === 'status') {
          const stateText = lang === 'en'
            ? `pi-tt: ${enabled ? 'on' : 'off'} (${lang})`
            : `pi-tt：${enabled ? '开启' : '关闭'} (${lang})`;
          ctx?.ui?.notify?.(stateText, 'info');
          return;
        }
        ctx?.ui?.notify?.('Usage: /tt [on|off|zh|en|status]', 'warning');
      },
    });
  }

  pi.on('session_start', () => {
    reset();
    if (typeof pi.getFlag === 'function') {
      if (pi.getFlag('no-tt') === true) enabled = false;
      const flagLang = normalizeLang(pi.getFlag('tt-lang'));
      if (flagLang) lang = flagLang;
    }
  });

  pi.on('session_shutdown', (event, ctx) => {
    if (event?.reason === 'quit' && canRender(ctx) && lastTitle) {
      let base: string | undefined;
      try {
        base = defaultTitle(ctx);
      } catch {
        base = undefined;
      }
      reset();
      if (base) {
        try {
          ctx.ui.setTitle(base);
        } catch {
          // Ignore write failures if stdout is already closed during signal shutdown.
        }
      }
      return;
    }
    reset();
  });

  pi.on('agent_start', (_event, ctx) => {
    if (!canRender(ctx)) return;
    if (!running) {
      firstStep = '';
      firstStepCallId = '';
      firstStepSubstantive = false;
      resultKey = '';
      step = undefined;
      activeCalls.clear();
      namedCalls.clear();
    }
    running = true;
    runOutcome = 'completed';
    render(ctx);
  });

  pi.on('message_end', (event) => {
    if (!running) return;
    const message = event?.message;
    if (!message || message.role !== 'assistant') return;
    runOutcome = message.stopReason === 'error' ? 'error' : message.stopReason === 'aborted' ? 'aborted' : 'completed';
  });

  pi.on('tool_execution_start', (event, ctx) => {
    if (!running || !canRender(ctx)) return;
    if (event.parentToolCallId && namedCalls.has(event.parentToolCallId)) {
      namedCalls.add(event.toolCallId);
      return;
    }
    const next = describeStep(event.toolName, event.args, MESSAGES[lang]);
    if (!next) return;
    if (next.declared) namedCalls.add(event.toolCallId);

    const prevFirstStep: FirstStepSnapshot = {
      label: firstStep,
      callId: firstStepCallId,
      substantive: firstStepSubstantive,
    };
    if (!firstStep || (!firstStepSubstantive && next.substantive)) {
      firstStep = next.label;
      firstStepCallId = event.toolCallId;
      firstStepSubstantive = next.substantive;
    }

    const prevStep = step;
    if (!next.declared && step?.group === next.group) {
      if (step.declared || step.label === next.label) {
        activeCalls.set(event.toolCallId, { step, prevStep, prevFirstStep, updatedTitle: false });
        return;
      }
      next.label = next.group;
    }

    activeCalls.set(event.toolCallId, { step: next, prevStep, prevFirstStep, updatedTitle: true });
    step = next;
    render(ctx);
  });

  pi.on('tool_execution_end', (event, ctx) => {
    namedCalls.delete(event.toolCallId);
    const entry = activeCalls.get(event.toolCallId);
    activeCalls.delete(event.toolCallId);
    if (!running || !entry) return;

    const didNotRun = event.isError === true && event.durationMs === undefined;
    if (didNotRun && firstStepCallId === event.toolCallId) {
      firstStep = entry.prevFirstStep.label;
      firstStepCallId = entry.prevFirstStep.callId;
      firstStepSubstantive = entry.prevFirstStep.substantive;
    }

    if (activeCalls.size > 0) {
      let nextActive: ActiveCallEntry | undefined;
      for (const candidate of activeCalls.values()) {
        if (candidate.step.declared) nextActive = candidate;
      }
      if (!nextActive) {
        for (const candidate of activeCalls.values()) nextActive = candidate;
      }
      if (nextActive && nextActive.step !== step) {
        step = nextActive.step;
        render(ctx);
      }
      return;
    }

    if (didNotRun && entry.updatedTitle && step === entry.step) {
      step = entry.prevStep;
      render(ctx);
    }
  });

  pi.on('ui_prompt_start', (_event, ctx) => {
    if (!canRender(ctx)) return;
    waiting = true;
    render(ctx);
  });

  pi.on('ui_prompt_end', (_event, ctx) => {
    if (!canRender(ctx)) return;
    waiting = false;
    render(ctx);
  });

  pi.on('session_before_compact', (_event, ctx) => {
    if (!canRender(ctx)) return;
    compacting = true;
    if (!running) resultKey = '';
    render(ctx);
  });

  pi.on('session_compact', (event, ctx) => {
    if (!canRender(ctx)) return;
    compacting = false;
    if (!running && event?.reason === 'manual') resultKey = 'completed';
    render(ctx);
  });

  pi.on('session_compact_failed', (event, ctx) => {
    if (!canRender(ctx)) return;
    compacting = false;
    if (running) runOutcome = event?.aborted ? 'aborted' : 'error';
    else if (event?.reason === 'manual') resultKey = event?.aborted ? 'aborted' : 'error';
    render(ctx);
  });

  pi.on('agent_settled', (event, ctx) => {
    if (!running) return;
    running = false;
    compacting = false;
    if (event?.aborted || runOutcome === 'aborted') resultKey = 'aborted';
    else if (runOutcome === 'error') resultKey = 'error';
    else resultKey = 'completed';
    activeCalls.clear();
    namedCalls.clear();
    render(ctx);
  });

  pi.on('session_info_changed', (_event, ctx) => {
    if (!canRender(ctx) || !lastTitle) return;
    render(ctx, true);
  });

  pi.on('session_tree', (_event, ctx) => {
    if (!canRender(ctx)) return;
    if (!running && !waiting && !compacting && resultKey) {
      resultKey = '';
      firstStep = '';
      firstStepCallId = '';
      firstStepSubstantive = false;
      step = undefined;
      render(ctx);
    }
  });
}
