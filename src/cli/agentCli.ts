import { renderCliManual } from "../core/agentGuide.ts";
import { readAgentCliAuthInfo, readRuntimeInfo } from "../core/workspace.ts";
import type {
  AgentRecord,
  ChannelRecord,
  EngineInfo,
  MessageRecord,
  ModelOption,
  OverviewSnapshot,
  SearchHit,
  TaskLogRecord,
  TaskRecord,
  TaskStatus,
} from "../shared/types.ts";

export interface AgentCliIO {
  stdin?: AsyncIterable<Uint8Array | string> & { isTTY?: boolean };
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  fetchImpl?: typeof fetch;
}

type CliMessage = MessageRecord & { senderHandle?: string };
type CliTask = TaskRecord & { assigneeHandle?: string | null; logs?: TaskLogRecord[] };

interface ApiErrorPayload {
  error?: string;
  hint?: string;
  code?: string;
}

const HELP_TEXT = `Usage:
  raftlite overview | status [--json]
  raftlite manual [overview|engine|agent|channel|task|message|search] [--json]
  raftlite engine list [--refresh] [--json]
  raftlite engine models <engineId> [--json]
  raftlite agent list [--json]
  raftlite agent show <@handle> [--json]
  raftlite agent create --name <N> [--handle <h>] --engine <E> [--model <M>] [--workdir <dir>] [--role <text>] [--assistant] [--json]
  raftlite agent update <@handle> [--name <N>] [--engine <E>] [--model <M>] [--workdir <dir>] [--role <text>] [--assistant] [--json]
  raftlite agent stop <@handle> [--json]
  raftlite agent reset <@handle> [--json]
  raftlite agent delete <@handle> [--yes] [--json]
  raftlite channel list [--json]
  raftlite channel show <#name> [--json]
  raftlite channel create --name <#name> [--workdir <dir>] [--agents <@a,@b>] [--json]
  raftlite channel update <#name> [--name <new>] [--workdir <dir>] [--agents <@a,@b>] [--add <@c,@d>] [--remove <@e>] [--json]
  raftlite channel delete <#name> [--yes] [--json]
  raftlite task list [--channel <#name> | --all] [--status todo|doing|done] [--assign <@handle>] [--json]
  raftlite task show <numOrId> [--channel <#name>] [--json]
  raftlite task create --title "..." [--channel <#name>] [--status todo|doing|done] [--assign <@handle>] [--json]
  raftlite task update <numOrId> [--channel <#name>] [--status todo|doing|done] [--assign <@handle>] [--title "..."] [--claim] [--json]
  raftlite read [--channel <#name>] [--limit <N>] [--json]
  raftlite send [--channel <#name>] [--task <num>] [--force] [message...] [--json]
  raftlite search <query> [--channel <#name>] [--limit <N>] [--json]

Environment (optional — auto-discovers ~/.raftlite/runtime.json when omitted):
  RAFTLITE_URL     Local Raft Lite server base URL (e.g. http://127.0.0.1:7420)
  RAFTLITE_TOKEN   Bearer token (owner token from runtime.json or agent token injected by Coordinator)
  RAFTLITE_HOME    Data directory override (defaults to ~/.raftlite)
`;

const NO_SERVER_HINT = "未检测到正在运行的 raft-lite 本地服务。请先运行 raftlite start 启动服务。";

function formatTimeHHMMSS(epochMs: number): string {
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function formatSenderHandle(msg: CliMessage): string {
  if (msg.senderHandle) {
    return msg.senderKind === "system" ? "system" : `@${msg.senderHandle.replace(/^@+/, "")}`;
  }
  if (msg.senderKind === "human") return "@me";
  if (msg.senderKind === "system") return "system";
  return `@${msg.senderName || msg.senderId}`;
}

export function formatCliMessageLine(msg: CliMessage): string {
  const time = formatTimeHHMMSS(msg.createdAt);
  const from = formatSenderHandle(msg);
  const taskSuffix = msg.task
    ? ` [linked task #${msg.task.number}: ${msg.task.title} (${msg.task.status})]`
    : "";
  return `[seq=${msg.seq} time=${time} from=${from}] ${msg.content}${taskSuffix}`;
}

async function readAllStdin(
  stdin: AsyncIterable<Uint8Array | string> & { isTTY?: boolean },
): Promise<string> {
  if (stdin.isTTY) {
    return "";
  }
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) {
    if (typeof chunk === "string") {
      chunks.push(Buffer.from(chunk, "utf8"));
    } else {
      chunks.push(Buffer.from(chunk));
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Safely reads optional piped stdin (e.g. heredoc for `agent create` when `--role` is omitted).
 * - If caller explicitly passed `io.stdin` (programmatic/tests), reads to EOF when non-TTY.
 * - If caller passed programmatic `io` hooks (`fetchImpl`/`stdout`/`stderr`) without `io.stdin`,
 *   skips touching global `process.stdin` so in-process test runners never block.
 * - For real CLI `process.stdin` when non-TTY, waits briefly for first byte/EOF so open idle pipes
 *   never hang the CLI while heredocs/pipes read completely.
 */
async function readOptionalStdin(io: AgentCliIO): Promise<string> {
  if (io.stdin) {
    return readAllStdin(io.stdin);
  }
  if (io.fetchImpl || io.stdout || io.stderr) {
    return "";
  }
  const procStdin = process.stdin;
  if (procStdin.isTTY || procStdin.readableEnded || procStdin.destroyed) {
    return "";
  }

  return new Promise<string>((resolvePromise) => {
    const chunks: Buffer[] = [];
    let settled = false;
    let receivedData = false;

    const cleanup = () => {
      procStdin.off("data", onData);
      procStdin.off("end", onEnd);
      procStdin.off("error", onError);
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(idleTimer);
      cleanup();
      if (!receivedData) {
        procStdin.pause();
      }
      resolvePromise(Buffer.concat(chunks).toString("utf8"));
    };

    const onData = (chunk: Buffer | string) => {
      receivedData = true;
      clearTimeout(idleTimer);
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
    };

    const onEnd = () => finish();
    const onError = () => finish();

    const idleTimer = setTimeout(() => {
      if (!receivedData) {
        finish();
      }
    }, 30);
    idleTimer.unref?.();

    procStdin.on("data", onData);
    procStdin.on("end", onEnd);
    procStdin.on("error", onError);
    procStdin.resume();
  });
}

function takeFlagValue(
  args: string[],
  index: number,
  eqValue?: string,
): { value: string | undefined; nextIndex: number } {
  if (eqValue !== undefined) {
    return { value: eqValue, nextIndex: index };
  }
  const next = args[index + 1];
  if (next === undefined) {
    return { value: undefined, nextIndex: index };
  }
  return { value: next, nextIndex: index + 1 };
}

function splitFlag(arg: string): { name: string; eqValue?: string } {
  const eqIdx = arg.indexOf("=");
  if (eqIdx === -1) return { name: arg };
  return { name: arg.slice(0, eqIdx), eqValue: arg.slice(eqIdx + 1) };
}

function stripGlobalFlags(argv: string[]): { args: string[]; json: boolean } {
  let json = false;
  const args: string[] = [];
  let passthrough = false;
  for (const item of argv) {
    if (passthrough) {
      args.push(item);
      continue;
    }
    if (item === "--") {
      passthrough = true;
      args.push(item);
      continue;
    }
    if (item === "--json") {
      json = true;
      continue;
    }
    args.push(item);
  }
  return { args, json };
}

function parseHandleList(rawItems: string[]): string[] {
  const handles: string[] = [];
  for (const item of rawItems) {
    for (const part of item.split(/[\s,]+/)) {
      const clean = part.trim().replace(/^@+/, "");
      if (clean) handles.push(clean);
    }
  }
  return Array.from(new Set(handles));
}

async function safeJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text.trim()) {
    return {} as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return { error: text.trim() || res.statusText } as unknown as T;
  }
}

function reportApiError(
  res: Response,
  data: ApiErrorPayload | null | undefined,
  ctx: Pick<CliContext, "err" | "out" | "json">,
): number {
  if (ctx.json && data) {
    ctx.out(JSON.stringify(data, null, 2));
  }
  const errMsg = data?.error || `${res.status} ${res.statusText}`.trim();
  const codeTag = data?.code ? ` [${data.code}]` : "";
  ctx.err(`错误: ${errMsg}${codeTag}`);
  if (data?.hint) {
    ctx.err(`提示: ${data.hint}`);
  }
  return 1;
}

interface CliContext {
  baseUrl: string;
  headers: Record<string, string>;
  fetchFn: typeof fetch;
  stdin: AsyncIterable<Uint8Array | string> & { isTTY?: boolean };
  io: AgentCliIO;
  out: (line: string) => void;
  err: (line: string) => void;
  json: boolean;
}

export async function runAgentCli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  io: AgentCliIO = {},
): Promise<number> {
  const out = io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const err = io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const stdin = io.stdin ?? process.stdin;
  const fetchFn = io.fetchImpl ?? fetch;

  const trimmedArgv = argv[0] === "raftlite" ? argv.slice(1) : [...argv];
  const { args: normalizedArgv, json } = stripGlobalFlags(trimmedArgv);
  const cmd = normalizedArgv[0];

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    out(HELP_TEXT.trimEnd());
    return 0;
  }

  // Offline commands: `--help` anywhere (before `--`) and `manual [topic]`
  const beforeDash = normalizedArgv.includes("--")
    ? normalizedArgv.slice(0, normalizedArgv.indexOf("--"))
    : normalizedArgv;
  if (beforeDash.includes("--help") || beforeDash.includes("-h")) {
    if (cmd === "manual") {
      const text = renderCliManual();
      out(json ? JSON.stringify({ topic: null, manual: text }, null, 2) : text.trimEnd());
      return 0;
    }
    const topicMap: Record<string, string> = {
      overview: "overview",
      status: "overview",
      engine: "engine",
      engines: "engine",
      agent: "agent",
      agents: "agent",
      channel: "channel",
      channels: "channel",
      task: "task",
      tasks: "task",
      read: "message",
      send: "message",
      search: "search",
    };
    if (topicMap[cmd]) {
      out(`${HELP_TEXT.trimEnd()}\n\n${renderCliManual(topicMap[cmd]).trimEnd()}`);
      return 0;
    }
    out(HELP_TEXT.trimEnd());
    return 0;
  }

  if (cmd === "manual") {
    const topic = normalizedArgv[1];
    const manualText = renderCliManual(topic);
    if (json) {
      out(JSON.stringify({ topic: topic ?? null, manual: manualText }, null, 2));
    } else {
      out(manualText.trimEnd());
    }
    return 0;
  }

  // Auto-discover endpoint & bearer token:
  // 1. Explicit RAFTLITE_URL / RAFTLITE_TOKEN env vars
  // 2. Per-agent wrapper auth file (RAFTLITE_AGENT_AUTH_FILE) — NEVER falls back to ownerToken!
  // 3. Human local CLI fallback: ~/.raftlite/runtime.json
  let baseUrl = (env.RAFTLITE_URL ?? "").trim().replace(/\/+$/, "");
  let token = (env.RAFTLITE_TOKEN ?? "").trim();
  const agentAuthFile = (env.RAFTLITE_AGENT_AUTH_FILE ?? "").trim();

  if (agentAuthFile) {
    const agentAuth = readAgentCliAuthInfo(agentAuthFile);
    if (agentAuth) {
      if (!baseUrl && agentAuth.url) {
        baseUrl = agentAuth.url.trim().replace(/\/+$/, "");
      }
      if (!token && agentAuth.token) {
        token = agentAuth.token.trim();
      }
    }
  } else if (!baseUrl || !token) {
    const runtime = readRuntimeInfo(env.RAFTLITE_HOME);
    if (runtime) {
      if (!baseUrl && runtime.url) {
        baseUrl = runtime.url.trim().replace(/\/+$/, "");
      }
      if (!token && runtime.ownerToken) {
        token = runtime.ownerToken.trim();
      }
    }
  }

  if (!baseUrl || !token) {
    err(`错误: ${NO_SERVER_HINT}`);
    err(`提示: ${NO_SERVER_HINT}`);
    return 1;
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  const ctx: CliContext = {
    baseUrl,
    headers,
    fetchFn,
    stdin,
    io,
    out,
    err,
    json,
  };

  try {
    const rest = normalizedArgv.slice(1);
    if (cmd === "overview" || cmd === "status") {
      return await handleOverview(rest, ctx);
    }
    if (cmd === "engine" || cmd === "engines") {
      return await handleEngine(rest, ctx);
    }
    if (cmd === "agent" || cmd === "agents") {
      return await handleAgent(rest, ctx);
    }
    if (cmd === "channel" || cmd === "channels") {
      return await handleChannel(rest, ctx);
    }
    if (cmd === "task" || cmd === "tasks") {
      return await handleTask(rest, ctx);
    }
    if (cmd === "read") {
      return await handleRead(rest, ctx);
    }
    if (cmd === "send") {
      return await handleSend(rest, ctx);
    }
    if (cmd === "search") {
      return await handleSearch(rest, ctx);
    }

    err(`错误: 未知子命令 "${cmd}"`);
    err(`提示: 运行 raftlite manual 查看全部可用命令与示例。`);
    return 1;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    err(`错误: 无法连接本地服务 (${baseUrl}): ${msg}`);
    err(`提示: ${NO_SERVER_HINT}`);
    return 1;
  }
}

// ============================================================================
// 1. overview (alias status)
// ============================================================================

async function handleOverview(args: string[], ctx: CliContext): Promise<number> {
  if (args.length > 0) {
    ctx.err(`错误: overview 不接受多余参数: ${args.join(" ")}`);
    return 1;
  }

  const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/overview`, {
    method: "GET",
    headers: { Authorization: ctx.headers.Authorization! },
  });

  const data = await safeJson<(OverviewSnapshot & ApiErrorPayload) & { overview?: OverviewSnapshot }>(res);
  if (!res.ok) {
    return reportApiError(res, data, ctx);
  }

  if (ctx.json) {
    ctx.out(JSON.stringify(data, null, 2));
    return 0;
  }

  const snap: OverviewSnapshot = data.overview ?? data;
  const readyIds = snap.engines?.readyIds ?? [];
  const readyLabel = readyIds.length > 0 ? readyIds.join(", ") : "none";
  ctx.out(
    `Scope: ${snap.scope} | Engines ready: ${snap.engines?.readyCount ?? readyIds.length}/${snap.engines?.totalCount ?? 0} (${readyLabel})`,
  );

  if (snap.assistant) {
    const modelSuffix = snap.assistant.model ? `/${snap.assistant.model}` : "";
    const errSuffix = snap.assistant.lastError ? ` error=${snap.assistant.lastError}` : "";
    ctx.out(
      `Assistant: @${snap.assistant.handle} (${snap.assistant.name}) [${snap.assistant.engine}${modelSuffix}] status=${snap.assistant.status}${errSuffix}`,
    );
  } else {
    ctx.out("Assistant: (未配置主助手)");
  }

  const agents = snap.agents ?? [];
  ctx.out(`Agents (${agents.length}):`);
  if (agents.length === 0) {
    ctx.out("  (none)");
  } else {
    for (const ag of agents) {
      const modelSuffix = ag.model ? `/${ag.model}` : "";
      const roleSuffix = ag.isAssistant ? " *assistant" : "";
      const actSuffix = ag.activityDetail ? ` activity="${ag.activityDetail}"` : "";
      const errSuffix = ag.lastError ? ` error=${ag.lastError}` : "";
      ctx.out(
        `  @${ag.handle} (${ag.name}) [${ag.engine}${modelSuffix}]${roleSuffix} status=${ag.status}${actSuffix}${errSuffix}`,
      );
    }
  }

  const channels = snap.channels ?? [];
  ctx.out(`Channels (${channels.length}):`);
  if (channels.length === 0) {
    ctx.out("  (none)");
  } else {
    for (const ch of channels) {
      const members =
        ch.agentHandles && ch.agentHandles.length > 0
          ? ch.agentHandles.map((h) => `@${h.replace(/^@+/, "")}`).join(",")
          : "(none)";
      const wd = ch.workdir ?? "(default)";
      const t = ch.tasks ?? { todo: 0, doing: 0, done: 0 };
      ctx.out(
        `  #${ch.name} (workdir=${wd}) members=${members} tasks: todo=${t.todo} doing=${t.doing} done=${t.done}`,
      );
    }
  }

  return 0;
}

// ============================================================================
// 3. engine
// ============================================================================

async function handleEngine(args: string[], ctx: CliContext): Promise<number> {
  const sub = args[0] ?? "list";

  if (sub === "list" || sub === "ls" || sub === "--refresh" || sub === "-r") {
    let refresh = sub === "--refresh" || sub === "-r";
    const startIdx = sub === "list" || sub === "ls" ? 1 : 0;
    for (let i = startIdx; i < args.length; i++) {
      const raw = args[i]!;
      if (raw === "--refresh" || raw === "-r") {
        refresh = true;
      } else {
        ctx.err(`错误: 未知参数 'engine list': ${raw}`);
        return 1;
      }
    }

    const qs = refresh ? "?refresh=1" : "";
    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/engines${qs}`, {
      method: "GET",
      headers: { Authorization: ctx.headers.Authorization! },
    });

    const data = await safeJson<{ engines?: EngineInfo[] } & ApiErrorPayload>(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }

    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }

    const engines = data.engines ?? [];
    if (engines.length === 0) {
      ctx.out("(no engines)");
      return 0;
    }

    for (const eng of engines) {
      const state =
        eng.available && eng.authenticated
          ? "ready"
          : eng.available
            ? "unauthenticated"
            : "not-installed";
      const modelsText =
        eng.models && eng.models.length > 0
          ? eng.models.map((m) => (m.isDefault ? `${m.id}*` : m.id)).join(",")
          : "default";
      const note = eng.statusNote ? ` note="${eng.statusNote}"` : "";
      ctx.out(
        `${eng.id} (${eng.name}) status=${state} available=${eng.available} auth=${eng.authenticated} models=[${modelsText}]${note}`,
      );
    }
    return 0;
  }

  if (sub === "models" || sub === "model") {
    const engineId = args[1]?.trim();
    if (!engineId || engineId.startsWith("-")) {
      ctx.err("错误: 请指定引擎 ID，例如 raftlite engine models claude");
      return 1;
    }

    const res = await ctx.fetchFn(
      `${ctx.baseUrl}/agent-api/engines/${encodeURIComponent(engineId)}/models`,
      {
        method: "GET",
        headers: { Authorization: ctx.headers.Authorization! },
      },
    );

    const data = await safeJson<{ engine?: string; models?: ModelOption[] } & ApiErrorPayload>(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }

    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }

    const models = data.models ?? [];
    if (models.length === 0) {
      ctx.out(`(no models listed for ${engineId})`);
      return 0;
    }

    for (const m of models) {
      ctx.out(`${m.id}${m.isDefault ? " (default)" : ""} — ${m.name}`);
    }
    return 0;
  }

  ctx.err(`错误: 未知 engine 子命令 "${sub}" (可用: list | models <engineId>)`);
  return 1;
}

// ============================================================================
// 4. agent
// ============================================================================

async function handleAgent(args: string[], ctx: CliContext): Promise<number> {
  const sub = args[0];
  if (!sub) {
    ctx.err("错误: 缺少 agent 子命令 (可用: list | show | create | update | stop | reset | delete)");
    return 1;
  }

  if (sub === "list" || sub === "ls") {
    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/agents`, {
      method: "GET",
      headers: { Authorization: ctx.headers.Authorization! },
    });
    const data = await safeJson<{ agents?: AgentRecord[] } & ApiErrorPayload>(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }
    const agents = data.agents ?? [];
    if (agents.length === 0) {
      ctx.out("(no agents)");
      return 0;
    }
    for (const ag of agents) {
      const modelSuffix = ag.model ? `/${ag.model}` : "";
      const roleTag = ag.isAssistant ? " *assistant" : "";
      const errSuffix = ag.lastError ? ` error=${ag.lastError}` : "";
      ctx.out(
        `@${ag.handle} (${ag.name}) [${ag.engine}${modelSuffix}]${roleTag} status=${ag.status} workdir=${ag.workdir}${errSuffix}`,
      );
    }
    return 0;
  }

  if (sub === "show" || sub === "get" || sub === "info") {
    const target = args[1]?.trim().replace(/^@+/, "");
    if (!target) {
      ctx.err("错误: 请指定要查看的 Agent 标识，例如 raftlite agent show @ajie");
      return 1;
    }
    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/agents/${encodeURIComponent(target)}`, {
      method: "GET",
      headers: { Authorization: ctx.headers.Authorization! },
    });
    const data = await safeJson<({ agent?: AgentRecord } & Partial<AgentRecord>) & ApiErrorPayload>(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }
    const ag = (data.agent ?? data) as AgentRecord;
    ctx.out(`@${ag.handle} (${ag.name})${ag.isAssistant ? " *assistant" : ""}`);
    ctx.out(`id: ${ag.id}`);
    ctx.out(`engine: ${ag.engine}${ag.model ? `/${ag.model}` : ""}`);
    ctx.out(`workdir: ${ag.workdir}`);
    ctx.out(
      `status: ${ag.status}${ag.activityDetail ? ` (${ag.activityDetail})` : ""}${ag.lastError ? ` error=${ag.lastError}` : ""}`,
    );
    ctx.out(`session: ${ag.sessionId ?? "(none)"}`);
    ctx.out("--- ROLE.md ---");
    ctx.out(ag.rolePrompt?.trim() || "(empty)");
    ctx.out("--- MEMORY.md ---");
    ctx.out(ag.memoryPreview?.trim() || "(empty)");
    return 0;
  }

  if (sub === "create" || sub === "add") {
    let name: string | undefined;
    let handle: string | undefined;
    let engine: string | undefined;
    let model: string | undefined;
    let workdir: string | undefined;
    let role: string | undefined;
    let assistant = false;

    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      const { name: flag, eqValue } = splitFlag(raw);
      if (flag === "--name" || flag === "-n") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --name 需要提供名称。");
          return 1;
        }
        name = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--handle") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --handle 需要提供英文标识。");
          return 1;
        }
        handle = taken.value.replace(/^@+/, "");
        i = taken.nextIndex;
      } else if (flag === "--engine" || flag === "-e") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --engine 需要提供引擎 ID (如 claude, codex)。");
          return 1;
        }
        engine = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--model" || flag === "-m") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --model 需要提供模型 ID。");
          return 1;
        }
        model = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--workdir" || flag === "--cwd" || flag === "-w") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --workdir 需要提供本地目录路径。");
          return 1;
        }
        workdir = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--role" || flag === "--role-prompt") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --role 需要提供角色人设说明。");
          return 1;
        }
        role = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--assistant") {
        assistant = eqValue === undefined ? true : eqValue !== "false" && eqValue !== "0";
      } else {
        ctx.err(`错误: 未知参数 'agent create': ${raw}`);
        return 1;
      }
    }

    if (role === undefined || role === "-") {
      const piped = role === "-" ? await readAllStdin(ctx.stdin) : await readOptionalStdin(ctx.io);
      if (piped.trim()) {
        role = piped.trim();
      } else if (role === "-") {
        role = undefined;
      }
    }

    if (!name || !name.trim()) {
      ctx.err("错误: 创建 Agent 需要 --name <名称>。");
      return 1;
    }
    if (!engine || !engine.trim()) {
      ctx.err("错误: 创建 Agent 需要 --engine <引擎ID>。可先运行 raftlite engine list 查看。");
      return 1;
    }

    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/agents`, {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({
        name: name.trim(),
        ...(handle !== undefined ? { handle } : {}),
        engine: engine.trim(),
        ...(model !== undefined ? { model } : {}),
        ...(workdir !== undefined ? { workdir } : {}),
        ...(role !== undefined ? { rolePrompt: role, role } : {}),
        ...(assistant ? { isAssistant: true, assistant: true } : {}),
      }),
    });

    const data = await safeJson<
      ({
        ok?: boolean;
        existed?: boolean;
        created?: boolean;
        idempotent?: boolean;
        reused?: boolean;
        agent?: AgentRecord;
      } & Partial<AgentRecord>) &
        ApiErrorPayload
    >(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }

    const ag = (data.agent ?? data) as AgentRecord;
    const reused =
      data.existed === true ||
      data.created === false ||
      data.idempotent === true ||
      data.reused === true ||
      res.status === 200;
    const modelSuffix = ag.model ? `/${ag.model}` : "";
    ctx.out(
      `agent @${ag.handle} (${ag.name}) ${reused ? "already exists (idempotent)" : "created"} [${ag.engine}${modelSuffix}] workdir=${ag.workdir}`,
    );
    if (reused && data.hint) {
      ctx.out(`提示: ${data.hint}`);
    }
    return 0;
  }

  if (sub === "update" || sub === "edit") {
    let target: string | undefined;
    let name: string | undefined;
    let engine: string | undefined;
    let model: string | undefined;
    let workdir: string | undefined;
    let role: string | undefined;
    let assistant: boolean | undefined;

    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      const { name: flag, eqValue } = splitFlag(raw);
      if (flag === "--name" || flag === "-n") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --name 需要提供名称。");
          return 1;
        }
        name = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--engine" || flag === "-e") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --engine 需要提供引擎 ID。");
          return 1;
        }
        engine = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--model" || flag === "-m") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --model 需要提供模型 ID。");
          return 1;
        }
        model = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--workdir" || flag === "--cwd" || flag === "-w") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --workdir 需要提供目录路径。");
          return 1;
        }
        workdir = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--role" || flag === "--role-prompt") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --role 需要提供角色人设说明。");
          return 1;
        }
        role = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--assistant") {
        assistant = eqValue === undefined ? true : eqValue !== "false" && eqValue !== "0";
      } else if (flag === "--no-assistant") {
        assistant = false;
      } else if (!raw.startsWith("-") && !target) {
        target = raw.trim().replace(/^@+/, "");
      } else {
        ctx.err(`错误: 未知参数 'agent update': ${raw}`);
        return 1;
      }
    }

    if (role === undefined || role === "-") {
      const piped = role === "-" ? await readAllStdin(ctx.stdin) : await readOptionalStdin(ctx.io);
      if (piped.trim()) {
        role = piped.trim();
      } else if (role === "-") {
        role = undefined;
      }
    }

    if (!target) {
      ctx.err("错误: 请指定要更新的 Agent，例如 raftlite agent update @ajie --model ...");
      return 1;
    }

    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/agents/${encodeURIComponent(target)}`, {
      method: "PATCH",
      headers: ctx.headers,
      body: JSON.stringify({
        ...(name !== undefined ? { name } : {}),
        ...(engine !== undefined ? { engine } : {}),
        ...(model !== undefined ? { model: model || null } : {}),
        ...(workdir !== undefined ? { workdir } : {}),
        ...(role !== undefined ? { rolePrompt: role, role } : {}),
        ...(assistant !== undefined ? { isAssistant: assistant, assistant } : {}),
      }),
    });

    const data = await safeJson<({ agent?: AgentRecord } & Partial<AgentRecord>) & ApiErrorPayload>(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }
    const ag = (data.agent ?? data) as AgentRecord;
    const modelSuffix = ag.model ? `/${ag.model}` : "";
    ctx.out(`agent @${ag.handle} (${ag.name}) updated [${ag.engine}${modelSuffix}] workdir=${ag.workdir}`);
    return 0;
  }

  if (sub === "stop" || sub === "abort") {
    const target = args[1]?.trim().replace(/^@+/, "");
    if (!target) {
      ctx.err("错误: 请指定要中止当前回合的 Agent，例如 raftlite agent stop @ajie");
      return 1;
    }
    const res = await ctx.fetchFn(
      `${ctx.baseUrl}/agent-api/agents/${encodeURIComponent(target)}/stop`,
      {
        method: "POST",
        headers: ctx.headers,
      },
    );
    const data = await safeJson<{ ok?: boolean; stopped?: boolean; agent?: AgentRecord } & ApiErrorPayload>(
      res,
    );
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }
    ctx.out(`agent @${data.agent?.handle ?? target} stopped`);
    return 0;
  }

  if (sub === "reset") {
    const target = args[1]?.trim().replace(/^@+/, "");
    if (!target) {
      ctx.err("错误: 请指定要重置会话的 Agent，例如 raftlite agent reset @ajie");
      return 1;
    }
    const res = await ctx.fetchFn(
      `${ctx.baseUrl}/agent-api/agents/${encodeURIComponent(target)}/reset`,
      {
        method: "POST",
        headers: ctx.headers,
      },
    );
    const data = await safeJson<{ ok?: boolean; agent?: AgentRecord } & ApiErrorPayload>(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }
    ctx.out(`agent @${data.agent?.handle ?? target} session reset`);
    return 0;
  }

  if (sub === "delete" || sub === "rm" || sub === "remove") {
    let target: string | undefined;
    let yes = false;
    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      if (raw === "--yes" || raw === "-y") {
        yes = true;
      } else if (!raw.startsWith("-") && !target) {
        target = raw.trim().replace(/^@+/, "");
      } else {
        ctx.err(`错误: 未知参数 'agent delete': ${raw}`);
        return 1;
      }
    }
    if (!target) {
      ctx.err("错误: 请指定要删除的 Agent，例如 raftlite agent delete @ajie --yes");
      return 1;
    }
    const res = await ctx.fetchFn(
      `${ctx.baseUrl}/agent-api/agents/${encodeURIComponent(target)}?yes=${yes ? "1" : "0"}`,
      {
        method: "DELETE",
        headers: { Authorization: ctx.headers.Authorization! },
      },
    );
    const data = await safeJson<{ ok?: boolean; agentId?: string } & ApiErrorPayload>(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }
    ctx.out(`agent @${target} deleted`);
    return 0;
  }

  ctx.err(
    `错误: 未知 agent 子命令 "${sub}" (可用: list | show | create | update | stop | reset | delete)`,
  );
  return 1;
}

// ============================================================================
// 5. channel
// ============================================================================

type CliChannel = ChannelRecord & {
  agentHandles?: string[];
  tasks?: { todo: number; doing: number; done: number };
};

async function handleChannel(args: string[], ctx: CliContext): Promise<number> {
  const sub = args[0];
  if (!sub) {
    ctx.err("错误: 缺少 channel 子命令 (可用: list | show | create | update | delete)");
    return 1;
  }

  if (sub === "list" || sub === "ls") {
    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/channels`, {
      method: "GET",
      headers: { Authorization: ctx.headers.Authorization! },
    });
    const data = await safeJson<{ channels?: CliChannel[] } & ApiErrorPayload>(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }
    const channels = data.channels ?? [];
    if (channels.length === 0) {
      ctx.out("(no channels)");
      return 0;
    }
    for (const ch of channels) {
      const members =
        ch.agentHandles && ch.agentHandles.length > 0
          ? ch.agentHandles.map((h) => `@${h.replace(/^@+/, "")}`).join(",")
          : ch.agentIds && ch.agentIds.length > 0
            ? ch.agentIds.join(",")
            : "(none)";
      const wd = ch.workdir ?? "(default)";
      const tasksPart = ch.tasks
        ? ` tasks: todo=${ch.tasks.todo} doing=${ch.tasks.doing} done=${ch.tasks.done}`
        : "";
      ctx.out(`#${ch.name}${ch.isDirect ? " [direct]" : ""} (workdir=${wd}) members=${members}${tasksPart}`);
    }
    return 0;
  }

  if (sub === "show" || sub === "get" || sub === "info") {
    const target = args[1]?.trim().replace(/^#+/, "");
    if (!target) {
      ctx.err("错误: 请指定要查看的频道名称，例如 raftlite channel show #search-v2");
      return 1;
    }
    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/channels/${encodeURIComponent(target)}`, {
      method: "GET",
      headers: { Authorization: ctx.headers.Authorization! },
    });
    const data = await safeJson<
      ({
        channel?: CliChannel;
        agents?: AgentRecord[];
        tasks?: CliTask[];
      } & Partial<CliChannel>) &
        ApiErrorPayload
    >(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }

    const ch = (data.channel ?? data) as CliChannel;
    const memberHandles = data.agents
      ? data.agents.map((a) => `@${a.handle}`)
      : ch.agentHandles
        ? ch.agentHandles.map((h) => `@${h.replace(/^@+/, "")}`)
        : ch.agentIds ?? [];

    ctx.out(`#${ch.name}${ch.isDirect ? " [direct]" : ""} (${ch.id})`);
    ctx.out(`workdir: ${ch.workdir ?? "(default)"}`);
    ctx.out(`members: ${memberHandles.length > 0 ? memberHandles.join(", ") : "(none)"}`);
    if (data.tasks) {
      ctx.out(`tasks (${data.tasks.length}):`);
      for (const t of data.tasks) {
        const who = t.assigneeHandle ? `@${t.assigneeHandle}` : "unassigned";
        ctx.out(`  #${t.number} [${t.status}] ${t.title} (assignee: ${who})`);
      }
    }
    return 0;
  }

  if (sub === "create" || sub === "add") {
    let name: string | undefined;
    let workdir: string | undefined;
    const agentsRaw: string[] = [];

    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      const { name: flag, eqValue } = splitFlag(raw);
      if (flag === "--name" || flag === "-n") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --name 需要提供频道名称。");
          return 1;
        }
        name = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--workdir" || flag === "--cwd" || flag === "-w") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --workdir 需要提供目录路径。");
          return 1;
        }
        workdir = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--agents" || flag === "--members" || flag === "-a") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --agents 需要提供成员标识列表，例如 \"@ajie,@xiaomei\"。");
          return 1;
        }
        agentsRaw.push(taken.value);
        i = taken.nextIndex;
      } else if (!raw.startsWith("-") && !name) {
        name = raw;
      } else {
        ctx.err(`错误: 未知参数 'channel create': ${raw}`);
        return 1;
      }
    }

    const cleanName = name?.trim().replace(/^#+/, "");
    if (!cleanName) {
      ctx.err("错误: 创建频道需要 --name <#name>。");
      return 1;
    }

    const parsedAgents = agentsRaw.length > 0 ? parseHandleList(agentsRaw) : undefined;
    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/channels`, {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({
        name: cleanName,
        ...(workdir !== undefined ? { workdir } : {}),
        ...(parsedAgents !== undefined ? { agents: parsedAgents, agentHandles: parsedAgents } : {}),
      }),
    });

    const data = await safeJson<
      ({
        ok?: boolean;
        existed?: boolean;
        created?: boolean;
        idempotent?: boolean;
        reused?: boolean;
        channel?: CliChannel;
      } & Partial<CliChannel>) &
        ApiErrorPayload
    >(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }

    const ch = (data.channel ?? data) as CliChannel;
    const reused =
      data.existed === true ||
      data.created === false ||
      data.idempotent === true ||
      data.reused === true ||
      res.status === 200;
    ctx.out(
      `channel #${ch.name} ${reused ? "already exists (idempotent)" : "created"} (workdir=${ch.workdir ?? "(default)"})`,
    );
    if (reused && data.hint) {
      ctx.out(`提示: ${data.hint}`);
    }
    return 0;
  }

  if (sub === "update" || sub === "edit") {
    let target: string | undefined;
    let newName: string | undefined;
    let workdir: string | undefined;
    let hasAgents = false;
    const agentsRaw: string[] = [];
    const addRaw: string[] = [];
    const removeRaw: string[] = [];

    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      const { name: flag, eqValue } = splitFlag(raw);
      if (flag === "--name" || flag === "-n") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --name 需要提供新频道名称。");
          return 1;
        }
        newName = taken.value.replace(/^#+/, "");
        i = taken.nextIndex;
      } else if (flag === "--workdir" || flag === "--cwd" || flag === "-w") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --workdir 需要提供目录路径。");
          return 1;
        }
        workdir = taken.value;
        i = taken.nextIndex;
      } else if (flag === "--agents" || flag === "--members") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --agents 需要提供成员标识列表。");
          return 1;
        }
        hasAgents = true;
        agentsRaw.push(taken.value);
        i = taken.nextIndex;
      } else if (flag === "--add") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --add 需要提供要加入频道的 @handle。");
          return 1;
        }
        addRaw.push(taken.value);
        i = taken.nextIndex;
      } else if (flag === "--remove") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --remove 需要提供要移出频道的 @handle。");
          return 1;
        }
        removeRaw.push(taken.value);
        i = taken.nextIndex;
      } else if (!raw.startsWith("-") && !target) {
        target = raw.trim().replace(/^#+/, "");
      } else {
        ctx.err(`错误: 未知参数 'channel update': ${raw}`);
        return 1;
      }
    }

    if (!target) {
      ctx.err("错误: 请指定要更新的频道，例如 raftlite channel update #search-v2 --add @ajie");
      return 1;
    }

    const parsedAgents = hasAgents ? parseHandleList(agentsRaw) : undefined;
    const parsedAdd = addRaw.length > 0 ? parseHandleList(addRaw) : undefined;
    const parsedRemove = removeRaw.length > 0 ? parseHandleList(removeRaw) : undefined;

    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/channels/${encodeURIComponent(target)}`, {
      method: "PATCH",
      headers: ctx.headers,
      body: JSON.stringify({
        ...(newName !== undefined ? { name: newName } : {}),
        ...(workdir !== undefined ? { workdir: workdir || null } : {}),
        ...(parsedAgents !== undefined ? { agents: parsedAgents, agentHandles: parsedAgents } : {}),
        ...(parsedAdd !== undefined ? { add: parsedAdd, addAgents: parsedAdd } : {}),
        ...(parsedRemove !== undefined ? { remove: parsedRemove, removeAgents: parsedRemove } : {}),
      }),
    });

    const data = await safeJson<({ channel?: CliChannel } & Partial<CliChannel>) & ApiErrorPayload>(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }
    const ch = (data.channel ?? data) as CliChannel;
    ctx.out(`channel #${ch.name} updated (workdir=${ch.workdir ?? "(default)"})`);
    return 0;
  }

  if (sub === "delete" || sub === "rm" || sub === "remove") {
    let target: string | undefined;
    let yes = false;
    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      if (raw === "--yes" || raw === "-y") {
        yes = true;
      } else if (!raw.startsWith("-") && !target) {
        target = raw.trim().replace(/^#+/, "");
      } else {
        ctx.err(`错误: 未知参数 'channel delete': ${raw}`);
        return 1;
      }
    }
    if (!target) {
      ctx.err("错误: 请指定要删除的频道，例如 raftlite channel delete #search-v2 --yes");
      return 1;
    }

    const res = await ctx.fetchFn(
      `${ctx.baseUrl}/agent-api/channels/${encodeURIComponent(target)}?yes=${yes ? "1" : "0"}`,
      {
        method: "DELETE",
        headers: { Authorization: ctx.headers.Authorization! },
      },
    );
    const data = await safeJson<{ ok?: boolean; channelId?: string } & ApiErrorPayload>(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }
    ctx.out(`channel #${target} deleted`);
    return 0;
  }

  ctx.err(`错误: 未知 channel 子命令 "${sub}" (可用: list | show | create | update | delete)`);
  return 1;
}

// ============================================================================
// 6. task
// ============================================================================

async function handleTask(args: string[], ctx: CliContext): Promise<number> {
  const sub = args[0];
  if (!sub) {
    ctx.err("错误: 缺少 task 子命令 (可用: list | show | create | update)");
    return 1;
  }

  if (sub === "list" || sub === "ls") {
    let channel: string | undefined;
    let all = false;
    let status: TaskStatus | undefined;
    let assign: string | undefined;

    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      const { name, eqValue } = splitFlag(raw);
      if (name === "--channel" || name === "-c") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --channel 需要提供频道名称。");
          return 1;
        }
        channel = taken.value;
        i = taken.nextIndex;
      } else if (name === "--all") {
        all = true;
      } else if (name === "--status" || name === "-s") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --status 需要提供 todo|doing|done。");
          return 1;
        }
        status = taken.value as TaskStatus;
        i = taken.nextIndex;
      } else if (name === "--assign" || name === "--assignee" || name === "-a") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --assign 需要提供 @handle。");
          return 1;
        }
        assign = taken.value;
        i = taken.nextIndex;
      } else if (!raw.startsWith("-") && !channel) {
        channel = raw;
      } else {
        ctx.err(`错误: 未知参数 'task list': ${raw}`);
        return 1;
      }
    }

    const query = new URLSearchParams();
    if (channel) query.set("channel", channel);
    if (all) query.set("all", "1");
    if (status) query.set("status", status);
    if (assign) {
      query.set("assign", assign);
      query.set("assignee", assign);
    }
    const qs = query.toString();

    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/tasks${qs ? `?${qs}` : ""}`, {
      method: "GET",
      headers: { Authorization: ctx.headers.Authorization! },
    });

    const data = await safeJson<
      {
        ok?: boolean;
        channel?: ChannelRecord;
        tasks?: CliTask[];
      } & ApiErrorPayload
    >(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }

    const tasks = data.tasks ?? [];
    if (tasks.length === 0) {
      if (all && !channel) {
        ctx.out("(no tasks)");
      } else {
        ctx.out(`(no tasks in #${data.channel?.name ?? channel?.replace(/^#+/, "") ?? "channel"})`);
      }
      return 0;
    }

    for (const t of tasks) {
      const who = t.assigneeHandle ? `@${t.assigneeHandle}` : "unassigned";
      const prefix = all && t.channelName ? `[#${t.channelName}] ` : "";
      ctx.out(`${prefix}#${t.number} [${t.status}] ${t.title} (assignee: ${who})`);
    }
    return 0;
  }

  if (sub === "show" || sub === "get" || sub === "info") {
    let channel: string | undefined;
    const positional: string[] = [];

    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      const { name, eqValue } = splitFlag(raw);
      if (name === "--channel" || name === "-c") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --channel 需要提供频道名称。");
          return 1;
        }
        channel = taken.value;
        i = taken.nextIndex;
      } else if (!raw.startsWith("-")) {
        positional.push(raw);
      } else {
        ctx.err(`错误: 未知参数 'task show': ${raw}`);
        return 1;
      }
    }

    const numOrId = positional[0]?.trim().replace(/^#+/, "");
    if (!numOrId) {
      ctx.err("错误: 请指定任务编号或 ID，例如 raftlite task show 1 --channel #dev");
      return 1;
    }

    const query = new URLSearchParams();
    if (channel) query.set("channel", channel);
    const qs = query.toString();

    const res = await ctx.fetchFn(
      `${ctx.baseUrl}/agent-api/tasks/${encodeURIComponent(numOrId)}${qs ? `?${qs}` : ""}`,
      {
        method: "GET",
        headers: { Authorization: ctx.headers.Authorization! },
      },
    );

    const data = await safeJson<
      ({
        ok?: boolean;
        task?: CliTask;
        logs?: TaskLogRecord[];
      } & Partial<CliTask>) &
        ApiErrorPayload
    >(res);
    if (!res.ok) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }

    const t = (data.task ?? data) as CliTask;
    const logs = data.logs ?? t.logs ?? [];
    const who = t.assigneeHandle ? `@${t.assigneeHandle}` : t.assigneeId ?? "unassigned";
    const chLabel = t.channelName ? `#${t.channelName} ` : "";
    ctx.out(`${chLabel}task #${t.number} (${t.id})`);
    ctx.out(`title: ${t.title}`);
    ctx.out(`status: ${t.status}`);
    ctx.out(`assignee: ${who}`);
    ctx.out(`logs (${logs.length}):`);
    if (logs.length === 0) {
      ctx.out("  (no execution logs)");
    } else {
      for (const log of logs) {
        ctx.out(`  [${log.stepKind}] ${log.detail}`);
      }
    }
    return 0;
  }

  if (sub === "create" || sub === "add") {
    let channel: string | undefined;
    let title: string | undefined;
    let status: TaskStatus | undefined;
    let assign: string | undefined;
    const positional: string[] = [];

    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      const { name, eqValue } = splitFlag(raw);
      if (name === "--channel" || name === "-c") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --channel 需要提供频道名称。");
          return 1;
        }
        channel = taken.value;
        i = taken.nextIndex;
      } else if (name === "--title" || name === "-t") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --title 需要提供任务标题。");
          return 1;
        }
        title = taken.value;
        i = taken.nextIndex;
      } else if (name === "--status" || name === "-s") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --status 需要提供 todo|doing|done。");
          return 1;
        }
        status = taken.value as TaskStatus;
        i = taken.nextIndex;
      } else if (name === "--assign" || name === "--assignee" || name === "-a") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --assign 需要提供 @handle。");
          return 1;
        }
        assign = taken.value;
        i = taken.nextIndex;
      } else if (!raw.startsWith("-")) {
        positional.push(raw);
      } else {
        ctx.err(`错误: 未知参数 'task create': ${raw}`);
        return 1;
      }
    }

    const finalTitle = (title ?? positional.join(" ")).trim();
    if (!finalTitle) {
      ctx.err("错误: 创建任务需要标题 (--title \"...\")。");
      return 1;
    }

    const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/tasks`, {
      method: "POST",
      headers: ctx.headers,
      body: JSON.stringify({
        channel,
        title: finalTitle,
        status,
        ...(assign !== undefined
          ? { assignToSelf: false, assigneeHandle: assign, assign }
          : {}),
      }),
    });

    const data = await safeJson<{ ok?: boolean; task?: TaskRecord } & ApiErrorPayload>(res);
    if (!res.ok || !data.task) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }

    ctx.out(`task #${data.task.number} created [${data.task.status}]: ${data.task.title}`);
    return 0;
  }

  if (sub === "update" || sub === "edit") {
    let channel: string | undefined;
    let status: TaskStatus | undefined;
    let title: string | undefined;
    let assign: string | undefined;
    let claim = false;
    const positional: string[] = [];

    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      const { name, eqValue } = splitFlag(raw);
      if (name === "--channel" || name === "-c") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --channel 需要提供频道名称。");
          return 1;
        }
        channel = taken.value;
        i = taken.nextIndex;
      } else if (name === "--status" || name === "-s") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --status 需要提供 todo|doing|done。");
          return 1;
        }
        status = taken.value as TaskStatus;
        i = taken.nextIndex;
      } else if (name === "--title" || name === "-t") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --title 需要提供新标题。");
          return 1;
        }
        title = taken.value;
        i = taken.nextIndex;
      } else if (name === "--assign" || name === "--assignee" || name === "-a") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          ctx.err("错误: --assign 需要提供 @handle。");
          return 1;
        }
        assign = taken.value;
        i = taken.nextIndex;
      } else if (name === "--claim") {
        claim = true;
      } else if (!raw.startsWith("-")) {
        positional.push(raw);
      } else {
        ctx.err(`错误: 未知参数 'task update': ${raw}`);
        return 1;
      }
    }

    const numOrId = positional[0]?.trim().replace(/^#+/, "");
    if (!numOrId) {
      ctx.err("错误: 请指定要更新的任务编号或 ID (例如 raftlite task update 1 --status done)。");
      return 1;
    }
    if (status === undefined && title === undefined && assign === undefined && !claim) {
      ctx.err("错误: 请至少指定 --status、--assign、--title 或 --claim 之一。");
      return 1;
    }

    const res = await ctx.fetchFn(
      `${ctx.baseUrl}/agent-api/tasks/${encodeURIComponent(numOrId)}`,
      {
        method: "PATCH",
        headers: ctx.headers,
        body: JSON.stringify({
          channel,
          status,
          title,
          claim,
          ...(assign !== undefined ? { assigneeHandle: assign, assign } : {}),
        }),
      },
    );

    const data = await safeJson<{ ok?: boolean; task?: TaskRecord } & ApiErrorPayload>(res);
    if (!res.ok || !data.task) {
      return reportApiError(res, data, ctx);
    }
    if (ctx.json) {
      ctx.out(JSON.stringify(data, null, 2));
      return 0;
    }

    ctx.out(`task #${data.task.number} updated [${data.task.status}]: ${data.task.title}`);
    return 0;
  }

  ctx.err(`错误: 未知 task 子命令 "${sub}" (可用: list | show | create | update)`);
  return 1;
}

// ============================================================================
// 7. read / send / search
// ============================================================================

async function handleRead(args: string[], ctx: CliContext): Promise<number> {
  let channel: string | undefined;
  let limit: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const raw = args[i]!;
    const { name, eqValue } = splitFlag(raw);
    if (name === "--channel" || name === "-c") {
      const taken = takeFlagValue(args, i, eqValue);
      if (taken.value === undefined) {
        ctx.err("错误: --channel 需要提供频道名称。");
        return 1;
      }
      channel = taken.value;
      i = taken.nextIndex;
    } else if (name === "--limit" || name === "-n" || name === "-l") {
      const taken = takeFlagValue(args, i, eqValue);
      if (taken.value === undefined) {
        ctx.err("错误: --limit 需要提供数字。");
        return 1;
      }
      limit = taken.value;
      i = taken.nextIndex;
    } else if (!raw.startsWith("-") && !channel) {
      channel = raw;
    } else {
      ctx.err(`错误: 未知参数 'read': ${raw}`);
      return 1;
    }
  }

  const query = new URLSearchParams();
  if (channel) query.set("channel", channel);
  if (limit) query.set("limit", limit);
  const qs = query.toString();

  const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/read${qs ? `?${qs}` : ""}`, {
    method: "GET",
    headers: { Authorization: ctx.headers.Authorization! },
  });

  const data = await safeJson<
    {
      channel?: ChannelRecord;
      messages?: CliMessage[];
    } & ApiErrorPayload
  >(res);

  if (!res.ok) {
    return reportApiError(res, data, ctx);
  }
  if (ctx.json) {
    ctx.out(JSON.stringify(data, null, 2));
    return 0;
  }

  const messages = data.messages ?? [];
  if (messages.length === 0) {
    ctx.out(`(no messages in #${data.channel?.name ?? channel?.replace(/^#+/, "") ?? "channel"})`);
    return 0;
  }

  for (const msg of messages) {
    ctx.out(formatCliMessageLine(msg));
  }
  return 0;
}

async function handleSend(args: string[], ctx: CliContext): Promise<number> {
  let channel: string | undefined;
  let taskNumberOrId: string | undefined;
  let force = false;
  const positional: string[] = [];
  let passthrough = false;

  for (let i = 0; i < args.length; i++) {
    const raw = args[i]!;
    if (passthrough) {
      positional.push(raw);
      continue;
    }
    if (raw === "--") {
      passthrough = true;
      continue;
    }
    const { name, eqValue } = splitFlag(raw);
    if (name === "--channel" || name === "-c") {
      const taken = takeFlagValue(args, i, eqValue);
      if (taken.value === undefined) {
        ctx.err("错误: --channel 需要提供频道名称。");
        return 1;
      }
      channel = taken.value;
      i = taken.nextIndex;
    } else if (name === "--task" || name === "-t") {
      const taken = takeFlagValue(args, i, eqValue);
      if (taken.value === undefined) {
        ctx.err("错误: --task 需要提供任务编号或 ID。");
        return 1;
      }
      taskNumberOrId = taken.value;
      i = taken.nextIndex;
    } else if (name === "--force" || name === "-f") {
      force = true;
    } else {
      positional.push(raw);
    }
  }

  let content = positional.join(" ");
  if (!content.trim()) {
    content = (await readAllStdin(ctx.stdin)).replace(/\n$/, "");
  }

  if (!content.trim()) {
    ctx.err("错误: 消息内容不能为空。请直接传入消息正文或通过 stdin 传入。");
    return 1;
  }

  const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/send`, {
    method: "POST",
    headers: ctx.headers,
    body: JSON.stringify({
      channel,
      content,
      taskNumberOrId,
      force,
    }),
  });

  if (res.status === 409) {
    const heldData = await safeJson<
      {
        held?: boolean;
        unseenCount?: number;
        unseen?: CliMessage[];
        hint?: string;
      } & ApiErrorPayload
    >(res);
    if (heldData.held) {
      if (ctx.json) {
        ctx.out(JSON.stringify(heldData, null, 2));
      }
      const lines: string[] = [];
      lines.push(`[HELD] ${heldData.hint ?? "存在尚未读取的新消息，发送已暂缓。"}`);
      if (heldData.unseen && heldData.unseen.length > 0) {
        lines.push("--- 未读消息 ---");
        for (const msg of heldData.unseen) {
          lines.push(formatCliMessageLine(msg));
        }
      }
      ctx.err(lines.join("\n"));
      return 2;
    }
    return reportApiError(res, heldData, ctx);
  }

  const data = await safeJson<
    {
      ok?: boolean;
      message?: CliMessage;
    } & ApiErrorPayload
  >(res);

  if (!res.ok) {
    return reportApiError(res, data, ctx);
  }
  if (ctx.json) {
    ctx.out(JSON.stringify(data, null, 2));
    return 0;
  }

  ctx.out(`sent [seq=${data.message?.seq}]`);
  return 0;
}

async function handleSearch(args: string[], ctx: CliContext): Promise<number> {
  let channel: string | undefined;
  let limit: string | undefined;
  let queryFlag: string | undefined;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const raw = args[i]!;
    const { name, eqValue } = splitFlag(raw);
    if (name === "--channel" || name === "-c") {
      const taken = takeFlagValue(args, i, eqValue);
      if (taken.value === undefined) {
        ctx.err("错误: --channel 需要提供频道名称。");
        return 1;
      }
      channel = taken.value;
      i = taken.nextIndex;
    } else if (name === "--limit" || name === "-n" || name === "-l") {
      const taken = takeFlagValue(args, i, eqValue);
      if (taken.value === undefined) {
        ctx.err("错误: --limit 需要提供数字。");
        return 1;
      }
      limit = taken.value;
      i = taken.nextIndex;
    } else if (name === "--query" || name === "-q") {
      const taken = takeFlagValue(args, i, eqValue);
      if (taken.value === undefined) {
        ctx.err("错误: --query 需要提供检索关键词。");
        return 1;
      }
      queryFlag = taken.value;
      i = taken.nextIndex;
    } else if (!raw.startsWith("-")) {
      positional.push(raw);
    } else {
      ctx.err(`错误: 未知参数 'search': ${raw}`);
      return 1;
    }
  }

  const searchQuery = (queryFlag ?? positional.join(" ")).trim();
  if (!searchQuery) {
    ctx.err("错误: 请提供要检索的关键词，例如 raftlite search \"复合索引\"");
    return 1;
  }

  const query = new URLSearchParams();
  query.set("q", searchQuery);
  if (channel) query.set("channel", channel);
  if (limit) query.set("limit", limit);

  const res = await ctx.fetchFn(`${ctx.baseUrl}/agent-api/search?${query.toString()}`, {
    method: "GET",
    headers: { Authorization: ctx.headers.Authorization! },
  });

  const data = await safeJson<
    {
      ok?: boolean;
      query?: string;
      hits?: SearchHit[];
      results?: SearchHit[];
      messages?: SearchHit[];
    } & ApiErrorPayload
  >(res);

  if (!res.ok) {
    return reportApiError(res, data, ctx);
  }
  if (ctx.json) {
    ctx.out(JSON.stringify(data, null, 2));
    return 0;
  }

  const hits = data.hits ?? data.results ?? data.messages ?? [];
  if (hits.length === 0) {
    ctx.out(`(no matches for "${searchQuery}")`);
    return 0;
  }

  for (const h of hits) {
    const time = formatTimeHHMMSS(h.createdAt);
    const from =
      h.senderKind === "system"
        ? "system"
        : `@${(h.senderHandle || h.senderName || h.senderId).replace(/^@+/, "")}`;
    ctx.out(`[#${h.channelName} seq=${h.seq} time=${time} from=${from}] ${h.snippet || h.content}`);
  }
  return 0;
}
