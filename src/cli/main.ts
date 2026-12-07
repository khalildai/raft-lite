#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MIN_NODE_MAJOR = 24;

const CLI_SUBCOMMANDS = new Set([
  "overview",
  "status",
  "manual",
  "engine",
  "engines",
  "agent",
  "agents",
  "channel",
  "channels",
  "task",
  "tasks",
  "read",
  "send",
  "search",
]);

const LOOPBACK_BIND_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

function readPackageVersion(): string {
  try {
    const selfFilePath = fileURLToPath(import.meta.url);
    const pkgPath = resolve(dirname(selfFilePath), "../../package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version || "0.1.0";
  } catch {
    return "0.1.0";
  }
}

function ensureSupportedNodeVersion(): void {
  const rawVersion = (process.env.RAFTLITE_TEST_NODE_VERSION || process.versions.node || "").replace(
    /^v/i,
    "",
  );
  const major = Number(rawVersion.split(".")[0] || 0);
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    const shown = rawVersion ? `v${rawVersion}` : process.version;
    console.error(
      [
        `raft-lite 需要 Node.js >= ${MIN_NODE_MAJOR}（当前检测到 ${shown}），以使用内置零编译 node:sqlite。`,
        `raft-lite requires Node.js >= ${MIN_NODE_MAJOR} (detected ${shown}) for built-in zero-compile node:sqlite.`,
        `升级方式 / Upgrade: nvm install ${MIN_NODE_MAJOR} && nvm use ${MIN_NODE_MAJOR}  (or https://nodejs.org)`,
      ].join("\n"),
    );
    process.exit(1);
  }
}

function printMainHelp(): void {
  console.log(
    [
      "raft-lite — 极致轻量化 · 本地数据安全的 AI-Native 多 Agent 协作工作台",
      "",
      "守护进程生命周期:",
      "  raftlite [start] [--port 7420] [--no-open] [--home ~/.raftlite]",
      "  raftlite stop    [--home ~/.raftlite]",
      "  raftlite doctor  [--json]",
      "  raftlite --version | -v | -V",
      "",
      "AI-Native 管理与协作 CLI (自动读取 ~/.raftlite/runtime.json，所有命令支持 --json):",
      "  raftlite overview | status",
      "  raftlite manual [overview|engine|agent|channel|task|message|search]",
      "  raftlite engine  list [--refresh] | models <engineId>",
      "  raftlite agent   list | show <@h> | create | update <@h> | stop <@h> | reset <@h> | delete <@h> [--yes]",
      "  raftlite channel list | show <#c> | create | update <#c> | delete <#c> [--yes]",
      "  raftlite task    list [--channel <#c>|--all] | show <num> | create | update <num>",
      "  raftlite read    [--channel <#c>] [--limit <N>]",
      "  raftlite send    [--channel <#c>] [--task <num>] [--force] [message...]",
      "  raftlite search  <query> [--channel <#c>] [--limit <N>]",
    ].join("\n"),
  );
}

function hasHelpFlag(args: string[]): boolean {
  return args.includes("--help") || args.includes("-h");
}

function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.unref();
  } catch {
    // Ignore browser launch errors
  }
}

function parseStartFlags(args: string[]) {
  let rawPort: string | number = process.env.RAFTLITE_PORT || 7420;
  let host = "127.0.0.1";
  let noOpen = false;
  let allowLan = false;
  let stopOnStdinClose = false;
  let homeOverride: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--port" && args[i + 1] !== undefined) {
      rawPort = args[++i]!;
    } else if (arg?.startsWith("--port=")) {
      rawPort = arg.slice("--port=".length);
    } else if (arg === "--host" && args[i + 1]) {
      host = args[++i]!;
    } else if (arg?.startsWith("--host=")) {
      host = arg.slice("--host=".length);
    } else if (arg === "--allow-lan") {
      allowLan = true;
    } else if (arg === "--no-open") {
      noOpen = true;
    } else if (arg === "--stop-on-stdin-close") {
      stopOnStdinClose = true;
    } else if (arg === "--home" && args[i + 1]) {
      homeOverride = args[++i];
    } else if (arg?.startsWith("--home=")) {
      homeOverride = arg.slice("--home=".length);
    }
  }
  const port = typeof rawPort === "number" ? rawPort : Number(String(rawPort).trim());
  return { port, rawPort, host, noOpen, allowLan, stopOnStdinClose, homeOverride };
}

function isStartFlag(arg: string | undefined): boolean {
  if (!arg) return false;
  return (
    arg === "--port" ||
    arg.startsWith("--port=") ||
    arg === "--host" ||
    arg.startsWith("--host=") ||
    arg === "--allow-lan" ||
    arg === "--no-open" ||
    arg === "--stop-on-stdin-close" ||
    arg === "--home" ||
    arg.startsWith("--home=")
  );
}

async function probeRunningInstance(url: string): Promise<{ ok: boolean; pid?: number }> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    const res = await fetch(`${url.replace(/\/+$/, "")}/api/health`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { ok: false };
    const body = (await res.json()) as { ok?: boolean; pid?: number };
    return { ok: Boolean(body?.ok), pid: body?.pid };
  } catch {
    return { ok: false };
  }
}

async function stopServer(args: string[]): Promise<number> {
  const { readRuntimeInfo, removeRuntimeInfo, resolveHomeDir } = await import(
    "../core/workspace.ts"
  );
  const { homeOverride } = parseStartFlags(args);
  const homeDir = resolveHomeDir(homeOverride);
  const runtime = readRuntimeInfo(homeDir);
  if (!runtime || !runtime.pid) {
    console.log("当前未检测到正在运行的 raft-lite 本地服务。");
    return 0;
  }

  let alive = false;
  try {
    process.kill(runtime.pid, 0);
    alive = true;
  } catch {
    alive = false;
  }

  if (!alive) {
    removeRuntimeInfo(homeDir);
    console.log("已清理陈旧的运行状态记录（服务未在运行）。");
    return 0;
  }

  try {
    process.kill(runtime.pid, "SIGTERM");
  } catch (err) {
    console.error(
      `无法停止进程 (pid ${runtime.pid}): ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  }

  const deadline = Date.now() + 3500;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 120));
    try {
      process.kill(runtime.pid, 0);
    } catch {
      removeRuntimeInfo(homeDir);
      console.log(`raft-lite 本地服务已优雅停止 (pid ${runtime.pid})。`);
      return 0;
    }
  }

  removeRuntimeInfo(homeDir);
  console.log(`已向 raft-lite 发送停止信号 (pid ${runtime.pid})。`);
  return 0;
}

async function runDoctor(args: string[]): Promise<number> {
  const [{ readRuntimeInfo, resolveHomeDir }, { createOarEngineHost }] = await Promise.all([
    import("../core/workspace.ts"),
    import("../engine/oarHost.ts"),
  ]);
  const json = args.includes("--json");
  const { homeOverride } = parseStartFlags(args);
  const homeDir = resolveHomeDir(homeOverride);
  const runtime = readRuntimeInfo(homeDir);
  const health = runtime?.url ? await probeRunningInstance(runtime.url) : { ok: false };
  const engineHost = createOarEngineHost({ homeDir });
  const engines = await engineHost.listEngines(true);
  const ready = engines.filter((e) => e.available && e.authenticated);
  const installed = engines.filter((e) => e.available);

  const checkPerm = (p: string): string => {
    if (!existsSync(p)) return "absent";
    return `0${(statSync(p).mode & 0o777).toString(8)}`;
  };

  const report = {
    nodeVersion: process.version,
    homeDir,
    permissions: {
      homeDir: checkPerm(homeDir),
      db: checkPerm(join(homeDir, "raftlite.db")),
      runtimeJson: checkPerm(join(homeDir, "runtime.json")),
      secretsJson: checkPerm(join(homeDir, "secrets.json")),
    },
    daemon: {
      running: health.ok,
      url: health.ok ? runtime?.url ?? null : null,
      pid: health.pid ?? null,
    },
    engines: {
      readyCount: ready.length,
      installedCount: installed.length,
      readyIds: ready.map((e) => e.id),
      installedIds: installed.map((e) => e.id),
    },
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }

  console.log("raft-lite 本机健康与安全自检 (Doctor)");
  console.log(`  Node.js      : ${report.nodeVersion} (内置 node:sqlite 已启用)`);
  console.log(`  数据目录     : ${report.homeDir} (mode ${report.permissions.homeDir})`);
  console.log(
    `  凭证文件权限 : db=${report.permissions.db} runtime=${report.permissions.runtimeJson} secrets=${report.permissions.secretsJson}`,
  );
  console.log(
    `  本地守护进程 : ${
      report.daemon.running
        ? `运行中 (${report.daemon.url}, pid ${report.daemon.pid})`
        : "未启动（运行 raftlite start 启动）"
    }`,
  );
  console.log(
    `  本地引擎就绪 : ${report.engines.readyCount}/${engines.length} (${
      report.engines.readyIds.join(", ") || "none"
    })`,
  );
  return 0;
}

async function startServer(args: string[]): Promise<void> {
  const { port, rawPort, host, noOpen, allowLan, stopOnStdinClose, homeOverride } =
    parseStartFlags(args);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`参数错误：无效的端口号 "${String(rawPort)}"（需为 1–65535 之间的整数）。`);
    process.exit(1);
  }

  if (!LOOPBACK_BIND_HOSTS.has(host.toLowerCase()) && !allowLan) {
    console.error(
      `安全拦截：默认禁止绑定非本机回环地址 "${host}"，以防局域网未授权访问本地代码与密钥。`,
    );
    console.error(`提示：保持默认 127.0.0.1 即可；若确需局域网访问请显式传入 --allow-lan。`);
    process.exit(1);
  }

  const [
    { serve },
    { createAgentCoordinator },
    { RealtimeEventBus },
    { LocalSecretStore },
    { readRuntimeInfo, removeRuntimeInfo, resolveHomeDir, writeRuntimeInfo },
    { RaftLiteStore },
    { createOarEngineHost },
    { createApp },
  ] = await Promise.all([
    import("@hono/node-server"),
    import("../core/coordinator.ts"),
    import("../core/eventBus.ts"),
    import("../core/secrets.ts"),
    import("../core/workspace.ts"),
    import("../db/store.ts"),
    import("../engine/oarHost.ts"),
    import("../server/app.ts"),
  ]);

  const homeDir = resolveHomeDir(homeOverride);
  const candidateUrl = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;
  const existingRuntime = readRuntimeInfo(homeDir);
  const probeUrl = existingRuntime?.url || candidateUrl;
  const alreadyRunning = await probeRunningInstance(probeUrl);
  if (alreadyRunning.ok && probeUrl.endsWith(`:${port}`)) {
    console.log(`raft-lite 已在运行: ${probeUrl} (pid ${alreadyRunning.pid})`);
    if (!noOpen) {
      openBrowser(probeUrl);
    }
    return;
  }

  const store = new RaftLiteStore(homeDir);
  const secretStore = new LocalSecretStore(homeDir);
  const uiSessionSecret = secretStore.getOrCreateUiSessionSecret();
  const eventBus = new RealtimeEventBus();
  const engineHost = createOarEngineHost({ homeDir });
  const ownerToken = `sk_owner_${randomBytes(24).toString("hex")}`;

  const selfFilePath = fileURLToPath(import.meta.url);
  // Locate built web assets (`dist/web`) relative to either `src/cli/main.ts` or `dist/cli/main.js`
  const repoRoot = resolve(dirname(selfFilePath), "../..");
  const candidateWebDirs = [
    join(repoRoot, "dist/web"),
    join(dirname(selfFilePath), "../web"),
  ];
  const staticDir = candidateWebDirs.find((d) => existsSync(join(d, "index.html")));

  let boundUrl = candidateUrl;
  const coordinator = createAgentCoordinator({
    store,
    engineHost,
    eventBus,
    serverUrl: () => boundUrl,
    cliEntryPath: selfFilePath,
  });

  if (process.env.RAFTLITE_SEED_GENERAL === "1" && store.listChannels().length === 0) {
    store.createChannel({
      name: "general",
      workdir: process.cwd(),
      agentIds: [],
    });
  }

  const app = createApp({
    store,
    engineHost,
    coordinator,
    eventBus,
    staticDir,
    ownerToken,
    uiSessionSecret,
    allowLan,
  });

  const server = serve(
    {
      fetch: app.fetch,
      hostname: host,
      port,
    },
    (info) => {
      const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host;
      boundUrl = `http://${displayHost}:${info.port}`;
      writeRuntimeInfo(homeDir, {
        url: boundUrl,
        ownerToken,
        pid: process.pid,
        startedAt: Date.now(),
      });
      console.log(`raft-lite running at ${boundUrl}`);
      console.log(`data directory: ${homeDir}`);
      if (!noOpen) {
        openBrowser(boundUrl);
      }
      // Warm engine detection cache in the background
      void engineHost.listEngines(false).catch(() => undefined);
    },
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    removeRuntimeInfo(homeDir, process.pid);
    await coordinator.shutdown();
    server.close();
    store.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  if (stopOnStdinClose) {
    process.stdin.resume();
    process.stdin.on("end", () => void shutdown());
    process.stdin.on("close", () => void shutdown());
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const firstNonFlag = argv.find((a) => !a.startsWith("-"));
  const isAgentTokenMode = Boolean(
    process.env.RAFTLITE_TOKEN || process.env.RAFTLITE_AGENT_AUTH_FILE,
  );

  if (cmd === "--version" || cmd === "-v" || cmd === "-V" || cmd === "version") {
    console.log(readPackageVersion());
    return;
  }

  if (
    !isAgentTokenMode &&
    (cmd === "--help" ||
      cmd === "-h" ||
      cmd === "help" ||
      ((cmd === "start" ||
        cmd === "serve" ||
        cmd === "stop" ||
        cmd === "doctor" ||
        isStartFlag(cmd)) &&
        hasHelpFlag(argv)))
  ) {
    printMainHelp();
    return;
  }

  ensureSupportedNodeVersion();

  if (cmd === "stop") {
    const code = await stopServer(argv.slice(1));
    process.exit(code);
  }

  if (cmd === "doctor") {
    const code = await runDoctor(argv.slice(1));
    process.exit(code);
  }

  if (cmd && CLI_SUBCOMMANDS.has(cmd)) {
    const { runAgentCli } = await import("./agentCli.ts");
    const code = await runAgentCli(argv, process.env);
    process.exit(code);
  }

  if (firstNonFlag && CLI_SUBCOMMANDS.has(firstNonFlag) && !isStartFlag(cmd)) {
    const { runAgentCli } = await import("./agentCli.ts");
    const code = await runAgentCli(argv, process.env);
    process.exit(code);
  }

  if (isAgentTokenMode && (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help")) {
    const { runAgentCli } = await import("./agentCli.ts");
    const code = await runAgentCli(argv, process.env);
    process.exit(code);
  }

  if (!cmd || cmd === "start" || cmd === "serve" || isStartFlag(cmd)) {
    const rest = cmd === "start" || cmd === "serve" ? argv.slice(1) : argv;
    await startServer(rest);
    return;
  }

  const { runAgentCli } = await import("./agentCli.ts");
  const code = await runAgentCli(argv, process.env);
  process.exit(code);
}

void main();
