#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createAgentCoordinator } from "../core/coordinator.ts";
import { RealtimeEventBus } from "../core/eventBus.ts";
import { resolveHomeDir, writeRuntimeInfo } from "../core/workspace.ts";
import { RaftLiteStore } from "../db/store.ts";
import { createOarEngineHost } from "../engine/oarHost.ts";
import { createApp, type AppDeps } from "../server/app.ts";
import { runAgentCli } from "./agentCli.ts";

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
  let port = Number(process.env.RAFTLITE_PORT || 7420);
  let host = "127.0.0.1";
  let noOpen = false;
  let stopOnStdinClose = false;
  let homeOverride: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--port" && args[i + 1]) {
      port = Number(args[++i]);
    } else if (arg?.startsWith("--port=")) {
      port = Number(arg.slice("--port=".length));
    } else if (arg === "--host" && args[i + 1]) {
      host = args[++i]!;
    } else if (arg === "--no-open") {
      noOpen = true;
    } else if (arg === "--stop-on-stdin-close") {
      stopOnStdinClose = true;
    } else if (arg === "--home" && args[i + 1]) {
      homeOverride = args[++i];
    }
  }
  return { port, host, noOpen, stopOnStdinClose, homeOverride };
}

function isStartFlag(arg: string | undefined): boolean {
  if (!arg) return false;
  return (
    arg === "--port" ||
    arg.startsWith("--port=") ||
    arg === "--host" ||
    arg === "--no-open" ||
    arg === "--stop-on-stdin-close" ||
    arg === "--home"
  );
}

async function startServer(args: string[]): Promise<void> {
  const { port, host, noOpen, stopOnStdinClose, homeOverride } = parseStartFlags(args);
  const homeDir = resolveHomeDir(homeOverride);
  const store = new RaftLiteStore(homeDir);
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

  let boundUrl = `http://${host}:${port}`;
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
  } satisfies AppDeps);

  const server = serve(
    {
      fetch: app.fetch,
      hostname: host,
      port,
    },
    (info) => {
      boundUrl = `http://${host}:${info.port}`;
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

  if (cmd && CLI_SUBCOMMANDS.has(cmd)) {
    const code = await runAgentCli(argv, process.env);
    process.exit(code);
  }

  if (firstNonFlag && CLI_SUBCOMMANDS.has(firstNonFlag) && !isStartFlag(cmd)) {
    const code = await runAgentCli(argv, process.env);
    process.exit(code);
  }

  if (process.env.RAFTLITE_TOKEN && (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help")) {
    const code = await runAgentCli(argv, process.env);
    process.exit(code);
  }

  if (!cmd || cmd === "start" || cmd === "serve" || isStartFlag(cmd)) {
    const rest = cmd === "start" || cmd === "serve" ? argv.slice(1) : argv;
    await startServer(rest);
    return;
  }

  if (cmd === "--help" || cmd === "-h" || cmd === "help") {
    console.log(
      [
        "raft-lite — 超轻量本地多 Agent 频道协作工作台",
        "",
        "启动服务:",
        "  raftlite [start] [--port 7420] [--no-open] [--home ~/.raftlite]",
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
    return;
  }

  const code = await runAgentCli(argv, process.env);
  process.exit(code);
}

void main();
