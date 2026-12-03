#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { createAgentCoordinator } from "../core/coordinator.ts";
import { RealtimeEventBus } from "../core/eventBus.ts";
import { resolveHomeDir } from "../core/workspace.ts";
import { RaftLiteStore } from "../db/store.ts";
import { createOarEngineHost } from "../engine/oarHost.ts";
import { createApp } from "../server/app.ts";
import { runAgentCli } from "./agentCli.ts";

const AGENT_SUBCOMMANDS = new Set(["read", "send", "task"]);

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

async function startServer(args: string[]): Promise<void> {
  const { port, host, noOpen, stopOnStdinClose, homeOverride } = parseStartFlags(args);
  const homeDir = resolveHomeDir(homeOverride);
  const store = new RaftLiteStore(homeDir);
  const eventBus = new RealtimeEventBus();
  const engineHost = createOarEngineHost();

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

  // Seed a default welcome channel if database is brand new and has 0 channels
  if (store.listChannels().length === 0) {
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
  });

  const server = serve(
    {
      fetch: app.fetch,
      hostname: host,
      port,
    },
    (info) => {
      boundUrl = `http://${host}:${info.port}`;
      writeFileSync(
        join(homeDir, "runtime.json"),
        JSON.stringify({ url: boundUrl, pid: process.pid, startedAt: Date.now() }, null, 2),
        "utf8",
      );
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

  if (cmd && AGENT_SUBCOMMANDS.has(cmd)) {
    const code = await runAgentCli(argv, process.env);
    process.exit(code);
  }

  if (process.env.RAFTLITE_TOKEN && (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help")) {
    const code = await runAgentCli(argv, process.env);
    process.exit(code);
  }

  if (!cmd || cmd === "start" || cmd === "serve") {
    const rest = cmd ? argv.slice(1) : argv;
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
        "Agent 协作子命令 (由本地 Agent 进程调用):",
        "  raftlite read  --channel <#name> [--limit 20]",
        "  raftlite send  --channel <#name> [--task <num>] [message]",
        "  raftlite task  create --channel <#name> --title \"...\"",
        "  raftlite task  update <num> --channel <#name> --status doing|done",
      ].join("\n"),
    );
    return;
  }

  const code = await runAgentCli(argv, process.env);
  process.exit(code);
}

void main();
