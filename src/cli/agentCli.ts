import type { ChannelRecord, MessageRecord, TaskRecord, TaskStatus } from "../shared/types.ts";

export interface AgentCliIO {
  stdin?: AsyncIterable<Uint8Array | string> & { isTTY?: boolean };
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  fetchImpl?: typeof fetch;
}

type CliMessage = MessageRecord & { senderHandle?: string };
type CliTask = TaskRecord & { assigneeHandle?: string | null };

const HELP_TEXT = `Usage:
  raftlite read [--channel <#name>] [--limit <N>]
  raftlite send [--channel <#name>] [--task <num>] [--force] [message...]
  raftlite task create --title "..." [--channel <#name>] [--status todo|doing|done] [--assign <@handle>]
  raftlite task update <numOrId> [--channel <#name>] --status <todo|doing|done> [--title "..."] [--claim]
  raftlite task list [--channel <#name>]

Environment:
  RAFTLITE_URL     Local Raft Lite server base URL (e.g. http://127.0.0.1:7420)
  RAFTLITE_TOKEN   Agent bearer token injected by Coordinator

Examples:
  raftlite read --channel "#search-v2" --limit 20
  raftlite send --channel "#search-v2" "已完成索引重构，请 @xiaomei 验证"
  raftlite send --channel "#search-v2" --task 3 <<'EOF'
  多行进展汇报...
  EOF
  raftlite task create --channel "#search-v2" --title "补齐单元测试" --status doing
  raftlite task update 3 --channel "#search-v2" --status done
`;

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

function takeFlagValue(args: string[], index: number, eqValue?: string): { value: string | undefined; nextIndex: number } {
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

export async function runAgentCli(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  io: AgentCliIO = {},
): Promise<number> {
  const out = io.stdout ?? ((line: string) => process.stdout.write(`${line}\n`));
  const err = io.stderr ?? ((line: string) => process.stderr.write(`${line}\n`));
  const stdin = io.stdin ?? process.stdin;
  const fetchFn = io.fetchImpl ?? fetch;

  const normalizedArgv = argv[0] === "raftlite" ? argv.slice(1) : [...argv];
  const cmd = normalizedArgv[0];

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    out(HELP_TEXT.trimEnd());
    return 0;
  }

  // Allow subcommand `--help` without requiring env vars
  if (normalizedArgv.includes("--help") || normalizedArgv.includes("-h")) {
    out(HELP_TEXT.trimEnd());
    return 0;
  }

  const baseUrl = (env.RAFTLITE_URL ?? "").trim().replace(/\/+$/, "");
  const token = (env.RAFTLITE_TOKEN ?? "").trim();

  if (!baseUrl) {
    err("Error: RAFTLITE_URL is not set in environment.");
    return 1;
  }
  if (!token) {
    err("Error: RAFTLITE_TOKEN is not set in environment.");
    return 1;
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };

  try {
    if (cmd === "read") {
      return await handleRead(normalizedArgv.slice(1), baseUrl, headers, fetchFn, out, err);
    }
    if (cmd === "send") {
      return await handleSend(normalizedArgv.slice(1), baseUrl, headers, fetchFn, stdin, out, err);
    }
    if (cmd === "task" || cmd === "tasks") {
      return await handleTask(normalizedArgv.slice(1), baseUrl, headers, fetchFn, out, err);
    }

    err(`Unknown command: ${cmd}\n\n${HELP_TEXT.trimEnd()}`);
    return 1;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    err(`Error communicating with Raft Lite server (${baseUrl}): ${msg}`);
    return 1;
  }
}

async function handleRead(
  args: string[],
  baseUrl: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  let channel: string | undefined;
  let limit: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const raw = args[i]!;
    const { name, eqValue } = splitFlag(raw);
    if (name === "--channel" || name === "-c") {
      const taken = takeFlagValue(args, i, eqValue);
      if (taken.value === undefined) {
        err("Error: --channel requires a value.");
        return 1;
      }
      channel = taken.value;
      i = taken.nextIndex;
    } else if (name === "--limit" || name === "-n" || name === "-l") {
      const taken = takeFlagValue(args, i, eqValue);
      if (taken.value === undefined) {
        err("Error: --limit requires a number.");
        return 1;
      }
      limit = taken.value;
      i = taken.nextIndex;
    } else if (!raw.startsWith("-") && !channel) {
      channel = raw;
    } else {
      err(`Error: Unknown option for 'read': ${raw}`);
      return 1;
    }
  }

  const query = new URLSearchParams();
  if (channel) query.set("channel", channel);
  if (limit) query.set("limit", limit);
  const qs = query.toString();

  const res = await fetchFn(`${baseUrl}/agent-api/read${qs ? `?${qs}` : ""}`, {
    method: "GET",
    headers: { Authorization: headers.Authorization! },
  });

  const data = (await res.json()) as {
    error?: string;
    channel?: ChannelRecord;
    messages?: CliMessage[];
  };

  if (!res.ok) {
    err(`Error (${res.status}): ${data.error ?? res.statusText}`);
    return 1;
  }

  const messages = data.messages ?? [];
  if (messages.length === 0) {
    out(`(no messages in #${data.channel?.name ?? channel ?? "channel"})`);
    return 0;
  }

  for (const msg of messages) {
    out(formatCliMessageLine(msg));
  }
  return 0;
}

async function handleSend(
  args: string[],
  baseUrl: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
  stdin: AsyncIterable<Uint8Array | string> & { isTTY?: boolean },
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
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
        err("Error: --channel requires a value.");
        return 1;
      }
      channel = taken.value;
      i = taken.nextIndex;
    } else if (name === "--task" || name === "-t") {
      const taken = takeFlagValue(args, i, eqValue);
      if (taken.value === undefined) {
        err("Error: --task requires a task number or id.");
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
    content = (await readAllStdin(stdin)).replace(/\n$/, "");
  }

  if (!content.trim()) {
    err("Error: Message content is empty. Pass message text as arguments or via stdin.");
    return 1;
  }

  const res = await fetchFn(`${baseUrl}/agent-api/send`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      channel,
      content,
      taskNumberOrId,
      force,
    }),
  });

  if (res.status === 409) {
    const heldData = (await res.json()) as {
      held?: boolean;
      unseenCount?: number;
      unseen?: CliMessage[];
      hint?: string;
      error?: string;
    };
    const lines: string[] = [];
    lines.push(`[HELD] ${heldData.hint ?? "存在尚未读取的新消息，发送已暂缓。"}`);
    if (heldData.unseen && heldData.unseen.length > 0) {
      lines.push("--- 未读消息 ---");
      for (const msg of heldData.unseen) {
        lines.push(formatCliMessageLine(msg));
      }
    }
    err(lines.join("\n"));
    return 2;
  }

  const data = (await res.json()) as {
    ok?: boolean;
    error?: string;
    message?: CliMessage;
  };

  if (!res.ok) {
    err(`Error (${res.status}): ${data.error ?? res.statusText}`);
    return 1;
  }

  out(`sent [seq=${data.message?.seq}]`);
  return 0;
}

async function handleTask(
  args: string[],
  baseUrl: string,
  headers: Record<string, string>,
  fetchFn: typeof fetch,
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<number> {
  const sub = args[0];
  if (!sub) {
    err("Error: Missing task subcommand (expected: create | update | list).");
    return 1;
  }

  if (sub === "create") {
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
          err("Error: --channel requires a value.");
          return 1;
        }
        channel = taken.value;
        i = taken.nextIndex;
      } else if (name === "--title" || name === "-t") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          err("Error: --title requires a value.");
          return 1;
        }
        title = taken.value;
        i = taken.nextIndex;
      } else if (name === "--status" || name === "-s") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          err("Error: --status requires todo|doing|done.");
          return 1;
        }
        status = taken.value as TaskStatus;
        i = taken.nextIndex;
      } else if (name === "--assign" || name === "--assignee" || name === "-a") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          err("Error: --assign requires an @handle.");
          return 1;
        }
        assign = taken.value;
        i = taken.nextIndex;
      } else if (!raw.startsWith("-")) {
        positional.push(raw);
      } else {
        err(`Error: Unknown option for 'task create': ${raw}`);
        return 1;
      }
    }

    const finalTitle = (title ?? positional.join(" ")).trim();
    if (!finalTitle) {
      err("Error: Task title is required (--title \"...\").");
      return 1;
    }

    const res = await fetchFn(`${baseUrl}/agent-api/tasks`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        channel,
        title: finalTitle,
        status,
        assignToSelf: assign ? false : true,
        assigneeHandle: assign,
      }),
    });

    const data = (await res.json()) as { ok?: boolean; error?: string; task?: TaskRecord };
    if (!res.ok || !data.task) {
      err(`Error (${res.status}): ${data.error ?? res.statusText}`);
      return 1;
    }

    out(`task #${data.task.number} created [${data.task.status}]: ${data.task.title}`);
    return 0;
  }

  if (sub === "update") {
    let channel: string | undefined;
    let status: TaskStatus | undefined;
    let title: string | undefined;
    let claim = false;
    const positional: string[] = [];

    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      const { name, eqValue } = splitFlag(raw);
      if (name === "--channel" || name === "-c") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          err("Error: --channel requires a value.");
          return 1;
        }
        channel = taken.value;
        i = taken.nextIndex;
      } else if (name === "--status" || name === "-s") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          err("Error: --status requires todo|doing|done.");
          return 1;
        }
        status = taken.value as TaskStatus;
        i = taken.nextIndex;
      } else if (name === "--title" || name === "-t") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          err("Error: --title requires a value.");
          return 1;
        }
        title = taken.value;
        i = taken.nextIndex;
      } else if (name === "--claim") {
        claim = true;
      } else if (!raw.startsWith("-")) {
        positional.push(raw);
      } else {
        err(`Error: Unknown option for 'task update': ${raw}`);
        return 1;
      }
    }

    const numOrId = positional[0]?.trim().replace(/^#+/, "");
    if (!numOrId) {
      err("Error: Task number or ID is required (e.g. raftlite task update 1 --status done).");
      return 1;
    }
    if (status === undefined && title === undefined && !claim) {
      err("Error: Specify at least one of --status <todo|doing|done>, --title \"...\", or --claim.");
      return 1;
    }

    const res = await fetchFn(`${baseUrl}/agent-api/tasks/${encodeURIComponent(numOrId)}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        channel,
        status,
        title,
        claim,
      }),
    });

    const data = (await res.json()) as { ok?: boolean; error?: string; task?: TaskRecord };
    if (!res.ok || !data.task) {
      err(`Error (${res.status}): ${data.error ?? res.statusText}`);
      return 1;
    }

    out(`task #${data.task.number} updated [${data.task.status}]: ${data.task.title}`);
    return 0;
  }

  if (sub === "list" || sub === "ls") {
    let channel: string | undefined;
    for (let i = 1; i < args.length; i++) {
      const raw = args[i]!;
      const { name, eqValue } = splitFlag(raw);
      if (name === "--channel" || name === "-c") {
        const taken = takeFlagValue(args, i, eqValue);
        if (taken.value === undefined) {
          err("Error: --channel requires a value.");
          return 1;
        }
        channel = taken.value;
        i = taken.nextIndex;
      } else if (!raw.startsWith("-") && !channel) {
        channel = raw;
      } else {
        err(`Error: Unknown option for 'task list': ${raw}`);
        return 1;
      }
    }

    const query = new URLSearchParams();
    if (channel) query.set("channel", channel);
    const qs = query.toString();

    const res = await fetchFn(`${baseUrl}/agent-api/tasks${qs ? `?${qs}` : ""}`, {
      method: "GET",
      headers: { Authorization: headers.Authorization! },
    });

    const data = (await res.json()) as {
      ok?: boolean;
      error?: string;
      channel?: ChannelRecord;
      tasks?: CliTask[];
    };
    if (!res.ok) {
      err(`Error (${res.status}): ${data.error ?? res.statusText}`);
      return 1;
    }

    const tasks = data.tasks ?? [];
    if (tasks.length === 0) {
      out(`(no tasks in #${data.channel?.name ?? channel ?? "channel"})`);
      return 0;
    }

    for (const t of tasks) {
      const who = t.assigneeHandle ? `@${t.assigneeHandle}` : "unassigned";
      out(`#${t.number} [${t.status}] ${t.title} (assignee: ${who})`);
    }
    return 0;
  }

  err(`Unknown task subcommand: ${sub} (expected: create | update | list)`);
  return 1;
}
