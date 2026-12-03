import { existsSync } from "node:fs";
import {
  type AvailableInstallation,
  defaultRuntimes,
  type ExecutableInstallation,
  type InstallationSnapshot,
  installedSessionCapabilities,
  type Runtime,
  type RuntimeRegistry,
  type Session,
  UnsupportedOptionError,
  userShellEnvironment,
} from "@botiverse/oar";
import { ENGINE_API_KEY_ENV, LocalSecretStore } from "../core/secrets.ts";
import { resolveHomeDir } from "../core/workspace.ts";
import type {
  EngineHost,
  EngineInfo,
  EngineSession,
  EngineSessionCallbacks,
  EngineSessionOpenOptions,
  ModelOption,
  StepKind,
} from "../shared/types.ts";

const PRIORITY_ORDER = [
  "dsh",
  "claude",
  "codex",
  "kimi",
  "opencode",
  "qwen",
  "qoder",
  "grok",
  "antigravity",
  "pi",
  "codebuddy",
  "devin",
  "factory",
];

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(fallback);
      });
  });
}

function refusedOptions(runtime: Runtime, install: AvailableInstallation): Readonly<Record<string, unknown>> {
  try {
    return installedSessionCapabilities(runtime, install).refusedSessionOptions ?? {};
  } catch {
    return runtime.refusedSessionOptions ?? {};
  }
}

function isReplaceableResumeError(err: unknown): boolean {
  if (err instanceof UnsupportedOptionError) return true;
  const name = (err as Error)?.name ?? "";
  return (
    name === "SessionNotFoundError" ||
    name === "ResumeCwdError" ||
    /not found|no such session|cannot resume|lives in .* resumes it only there/i.test(String(err))
  );
}

function inlineEnvFallbackNote(env: Record<string, string>): string {
  const quote = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
  const pairs = Object.entries(env)
    .filter(([k]) => k.startsWith("RAFTLITE_"))
    .map(([k, v]) => `${k}=${quote(v)}`)
    .join(" ");
  const cli = env.RAFTLITE_CLI ? quote(env.RAFTLITE_CLI) : "raftlite";
  return [
    "## Shell 调用补充说明",
    "当前运行环境未自动继承环境变量，请在执行每条 `raftlite` 命令时加上前缀：",
    `\`${pairs} ${cli} ...\``,
  ].join("\n");
}

export function classifyToolStep(toolName: string, rawInput?: string): { stepKind: StepKind; detail: string } {
  const lower = (toolName || "tool").toLowerCase();
  let parsed: Record<string, unknown> | null = null;
  if (rawInput) {
    try {
      parsed = JSON.parse(rawInput) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  const pickPath = () =>
    String(
      parsed?.file_path ??
        parsed?.path ??
        parsed?.filePath ??
        parsed?.target_file ??
        parsed?.filename ??
        parsed?.pattern ??
        "",
    ).trim();

  const pickCmd = () =>
    String(parsed?.command ?? parsed?.cmd ?? parsed?.script ?? "").trim();

  if (lower.includes("bash") || lower.includes("shell") || lower.includes("exec") || lower === "command") {
    const cmd = pickCmd() || (rawInput ? rawInput.slice(0, 90) : toolName);
    const singleLine = cmd.replace(/\s+/g, " ").slice(0, 96);
    return { stepKind: "bash", detail: `$ ${singleLine}` };
  }
  if (lower.includes("edit") || lower.includes("write") || lower.includes("patch") || lower.includes("replace")) {
    const p = pickPath() || toolName;
    return { stepKind: "edit", detail: p.slice(0, 96) };
  }
  if (lower.includes("read") || lower.includes("view") || lower.includes("grep") || lower.includes("glob")) {
    const p = pickPath() || toolName;
    return { stepKind: "read", detail: p.slice(0, 96) };
  }
  const summary = pickPath() || pickCmd() || toolName;
  return { stepKind: "tool", detail: `${toolName}: ${summary}`.slice(0, 96) };
}

export interface OarEngineHostOptions {
  registry?: RuntimeRegistry;
  homeDir?: string;
}

export function createOarEngineHost(
  optsOrRegistry: OarEngineHostOptions | RuntimeRegistry = {},
): EngineHost {
  const isRegistry = typeof (optsOrRegistry as RuntimeRegistry).list === "function";
  const registry = isRegistry
    ? (optsOrRegistry as RuntimeRegistry)
    : ((optsOrRegistry as OarEngineHostOptions).registry ?? defaultRuntimes);
  const homeDir = isRegistry
    ? resolveHomeDir()
    : resolveHomeDir((optsOrRegistry as OarEngineHostOptions).homeDir);
  const secretStore = new LocalSecretStore(homeDir);

  const lastExecutable = new Map<string, ExecutableInstallation>();
  let cachedEngines: EngineInfo[] | null = null;
  let inflightScan: Promise<EngineInfo[]> | null = null;
  let shellEnvPromise: Promise<Record<string, string>> | null = null;

  async function getShellEnv(): Promise<Record<string, string>> {
    if (!shellEnvPromise) {
      shellEnvPromise = withTimeout(
        userShellEnvironment().then((snapshot) => {
          const clean: Record<string, string> = {};
          for (const [k, v] of Object.entries(snapshot.env)) {
            if (typeof v === "string") clean[k] = v;
          }
          if (clean.PATH && !process.env.RAFTLITE_SKIP_SHELL_ENV) {
            process.env.PATH = `${clean.PATH}:${process.env.PATH ?? ""}`;
          }
          return clean;
        }),
        4000,
        {} as Record<string, string>,
      );
    }
    return shellEnvPromise;
  }

  function resolveApiKeyEnvName(runtime: Runtime): string | undefined {
    const declared = runtime.credentials?.env?.find((e) => e.secret)?.name;
    return declared ?? ENGINE_API_KEY_ENV[runtime.id];
  }

  async function buildProbeEnv(engineId: string): Promise<Record<string, string>> {
    const shellEnv = await getShellEnv();
    const cleanProc: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === "string") cleanProc[k] = v;
    }
    return {
      ...shellEnv,
      ...cleanProc,
      ...secretStore.buildEngineEnv(engineId, homeDir),
    };
  }

  async function probeRuntime(runtime: Runtime): Promise<InstallationSnapshot | undefined> {
    await getShellEnv();
    try {
      const found = await withTimeout(
        runtime.installation ? runtime.installation() : Promise.resolve(undefined),
        6000,
        undefined,
      );
      if (found?.kind === "available") {
        if (found.via === "executable") {
          lastExecutable.set(runtime.id, found);
        }
        return found;
      }
      const prev = lastExecutable.get(runtime.id);
      if (found?.kind !== "unsupported" && prev && existsSync(prev.command)) {
        return prev;
      }
      return found;
    } catch {
      const prev = lastExecutable.get(runtime.id);
      if (prev && existsSync(prev.command)) return prev;
      return undefined;
    }
  }

  function orderedRuntimeList(): Runtime[] {
    const all = registry.list();
    const byId = new Map(all.map((r) => [r.id, r]));
    const ordered: Runtime[] = [];
    for (const id of PRIORITY_ORDER) {
      const rt = byId.get(id);
      if (rt) {
        ordered.push(rt);
        byId.delete(id);
      }
    }
    for (const rt of byId.values()) {
      ordered.push(rt);
    }
    return ordered;
  }

  async function inspectOne(runtime: Runtime): Promise<EngineInfo> {
    const name = runtime.brand?.name ?? runtime.id;
    const apiKeyEnv = resolveApiKeyEnvName(runtime);
    const hasApiKey = secretStore.hasEngineApiKey(runtime.id);
    const found = await probeRuntime(runtime);

    if (!found || found.kind !== "available") {
      return {
        id: runtime.id,
        name,
        available: false,
        authenticated: false,
        hasApiKey,
        ...(apiKeyEnv ? { apiKeyEnv } : {}),
        statusNote: found?.kind === "unsupported" ? `版本不兼容: ${found.reason}` : "未安装",
        models: [],
      };
    }

    const rawVersion = found.via === "executable" ? found.version : undefined;
    const version = rawVersion ? /\d+(?:\.\d+)+(?:-rc\.\d+|-alpha\.\d+)?/.exec(rawVersion)?.[0] ?? rawVersion : undefined;
    const binaryPath = found.via === "executable" ? found.command : undefined;
    const probeEnv = await buildProbeEnv(runtime.id);

    const [auth, modelRes] = await Promise.all([
      runtime.authStatus
        ? withTimeout(runtime.authStatus(found, { timeoutMs: 4500 }), 5000, undefined)
        : Promise.resolve(undefined),
      runtime.listModels
        ? withTimeout(
            runtime.listModels(found, { timeoutMs: 8000, env: probeEnv } as Parameters<NonNullable<Runtime["listModels"]>>[1]),
            8500,
            undefined,
          )
        : Promise.resolve(undefined),
    ]);

    const models: ModelOption[] =
      modelRes?.kind === "ok"
        ? modelRes.models
            .filter((m) => !m.disabled)
            .map((m) => ({
              id: m.id,
              name: m.displayName ?? m.id,
              ...(m.default ? { isDefault: true } : {}),
            }))
        : [];

    const authenticated =
      hasApiKey
        ? true
        : auth?.kind === "logged_in"
          ? true
          : auth?.kind === "logged_out" || modelRes?.kind === "unauthenticated"
            ? false
            : models.length > 0 || !runtime.authStatus;

    let statusNote = "本地 CLI · 已就绪";
    if (hasApiKey) {
      statusNote = `本地 CLI · 已配置本机密钥 (${apiKeyEnv ?? "API_KEY"})`;
    } else if (auth?.kind === "logged_in") {
      const plan = auth.account?.plan ? ` (${auth.account.plan})` : "";
      statusNote = `本地 CLI · 已登录${plan}`;
    } else if (auth?.kind === "logged_out" || modelRes?.kind === "unauthenticated") {
      statusNote = apiKeyEnv ? `已安装 · 需配置 ${apiKeyEnv} 或登录` : "已安装 · 待登录";
    }

    return {
      id: runtime.id,
      name,
      available: true,
      authenticated,
      hasApiKey,
      ...(apiKeyEnv ? { apiKeyEnv } : {}),
      ...(version ? { version } : {}),
      ...(binaryPath ? { binaryPath } : {}),
      statusNote,
      models,
    };
  }

  async function scanAll(): Promise<EngineInfo[]> {
    const list = await Promise.all(orderedRuntimeList().map((rt) => inspectOne(rt)));
    list.sort((a, b) => {
      const scoreA = (a.available ? 2 : 0) + (a.authenticated ? 1 : 0);
      const scoreB = (b.available ? 2 : 0) + (b.authenticated ? 1 : 0);
      return scoreB - scoreA;
    });
    cachedEngines = list;
    return list;
  }

  return {
    async listEngines(refresh = false): Promise<EngineInfo[]> {
      if (!refresh && cachedEngines) return cachedEngines;
      if (inflightScan) return inflightScan;
      inflightScan = scanAll().finally(() => {
        inflightScan = null;
      });
      return inflightScan;
    },

    async listModels(engineId: string): Promise<ModelOption[]> {
      const runtime = registry.require(engineId);
      const found = await probeRuntime(runtime);
      if (!found || found.kind !== "available" || !runtime.listModels) return [];
      const probeEnv = await buildProbeEnv(engineId);
      const res = await withTimeout(
        runtime.listModels(found, { timeoutMs: 8000, env: probeEnv } as Parameters<NonNullable<Runtime["listModels"]>>[1]),
        8500,
        undefined,
      );
      if (!res || res.kind !== "ok") return [];
      return res.models
        .filter((m) => !m.disabled)
        .map((m) => ({
          id: m.id,
          name: m.displayName ?? m.id,
          ...(m.default ? { isDefault: true } : {}),
        }));
    },

    async setEngineApiKey(engineId: string, apiKey: string | null): Promise<EngineInfo | null> {
      let runtime: Runtime;
      try {
        runtime = registry.require(engineId);
      } catch {
        return null;
      }
      secretStore.setEngineApiKey(engineId, apiKey);
      const refreshed = await inspectOne(runtime);
      if (cachedEngines) {
        cachedEngines = cachedEngines.map((e) => (e.id === engineId ? refreshed : e));
        cachedEngines.sort((a, b) => {
          const scoreA = (a.available ? 2 : 0) + (a.authenticated ? 1 : 0);
          const scoreB = (b.available ? 2 : 0) + (b.authenticated ? 1 : 0);
          return scoreB - scoreA;
        });
      }
      return refreshed;
    },

    async openSession(
      options: EngineSessionOpenOptions,
      callbacks: EngineSessionCallbacks,
    ): Promise<EngineSession> {
      const shellEnv = await getShellEnv();
      const runtime = registry.require(options.engine);
      const install = await probeRuntime(runtime);
      if (!install || install.kind !== "available") {
        throw new Error(`本地未检测到引擎 "${options.engine}"，请先安装对应 CLI。`);
      }

      const secretEnv = secretStore.buildEngineEnv(options.engine, homeDir);
      const mergedEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries({ ...shellEnv, ...process.env, ...secretEnv, ...options.env })) {
        if (typeof v === "string" && k !== "CLAUDECODE") {
          mergedEnv[k] = v;
        }
      }
      mergedEnv.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
      if (options.env.PATH) {
        mergedEnv.PATH = `${options.env.PATH}:${shellEnv.PATH ?? process.env.PATH ?? ""}`;
      }

      const refused = refusedOptions(runtime, install);
      let canAppend = !("appendSystemPrompt" in refused);
      const canEnv = !("env" in refused);
      const fullInstructions = canEnv
        ? options.appendSystemPrompt
        : `${options.appendSystemPrompt}\n\n${inlineEnvFallbackNote(options.env)}`;

      const baseOpts = {
        cwd: options.cwd,
        ...(canAppend ? { appendSystemPrompt: fullInstructions } : {}),
        ...(canEnv ? { env: mergedEnv } : {}),
        ...(options.model ? { model: options.model } : {}),
      };

      let session: Session;
      let resumed = false;
      let keptGuide = false;

      if (options.resumeSessionId) {
        try {
          session = await runtime.session(install, { ...baseOpts, resume: options.resumeSessionId });
          resumed = true;
        } catch (err) {
          if (err instanceof UnsupportedOptionError && err.option === "appendSystemPrompt" && baseOpts.appendSystemPrompt) {
            const { appendSystemPrompt: _, ...withoutPrompt } = baseOpts;
            try {
              session = await runtime.session(install, { ...withoutPrompt, resume: options.resumeSessionId });
              resumed = true;
              keptGuide = true;
            } catch (retryErr) {
              if (!isReplaceableResumeError(retryErr)) throw retryErr;
              session = await runtime.session(install, baseOpts);
            }
          } else if (isReplaceableResumeError(err)) {
            session = await runtime.session(install, baseOpts);
          } else {
            throw err;
          }
        }
      } else {
        try {
          session = await runtime.session(install, baseOpts);
        } catch (err) {
          if (err instanceof UnsupportedOptionError && err.option === "appendSystemPrompt" && baseOpts.appendSystemPrompt) {
            canAppend = false;
            const { appendSystemPrompt: _, ...withoutPrompt } = baseOpts;
            session = await runtime.session(install, withoutPrompt);
          } else {
            throw err;
          }
        }
      }

      if (session.id) {
        callbacks.onSessionId?.(session.id);
      }

      let disposed = false;
      let turnOpen = false;
      let lastThinkingAt = 0;
      const inflightCalls = new Map<string, { tool: string; input?: string; logged?: boolean }>();

      const emitToolIfReady = (callId: string, force = false) => {
        const entry = inflightCalls.get(callId);
        if (!entry || entry.logged) return;
        if (!entry.input && !force) return;
        entry.logged = true;
        const { stepKind, detail } = classifyToolStep(entry.tool, entry.input);
        callbacks.onActivity?.("tool", stepKind, detail);
      };

      session.events((event) => {
        if (session.id) {
          callbacks.onSessionId?.(session.id);
        }
        if (event.kind === "exited") {
          if (!disposed && turnOpen) {
            turnOpen = false;
            const reason =
              event.reason ?? (event.code !== null ? `进程退出 (code ${event.code})` : "引擎进程意外退出");
            callbacks.onTurnEnded?.({ kind: "failed", error: reason });
          }
          return;
        }
        if (event.agentPath.length > 0) return;

        switch (event.kind) {
          case "turn_started":
          case "turn_active":
            turnOpen = true;
            break;

          case "tool_call_started": {
            turnOpen = true;
            inflightCalls.set(event.callId, {
              tool: event.tool,
              ...(event.input ? { input: event.input } : {}),
            });
            if (event.input) emitToolIfReady(event.callId, true);
            break;
          }

          case "tool_call_input": {
            const existing = inflightCalls.get(event.callId);
            if (existing) {
              existing.input = event.input;
              emitToolIfReady(event.callId, true);
            }
            break;
          }

          case "tool_call_ended": {
            emitToolIfReady(event.callId, true);
            inflightCalls.delete(event.callId);
            break;
          }

          case "reasoning":
          case "text_delta": {
            turnOpen = true;
            const now = Date.now();
            if (now - lastThinkingAt > 1500) {
              lastThinkingAt = now;
              callbacks.onActivity?.("thinking", "note", "思考中…");
            }
            break;
          }

          case "turn_ended": {
            turnOpen = false;
            inflightCalls.clear();
            const outcome = event.outcome as { kind: string; reason?: string };
            if (outcome.kind === "failed") {
              callbacks.onTurnEnded?.({ kind: "failed", error: outcome.reason ?? "回合执行失败" });
            } else if (outcome.kind === "aborted") {
              callbacks.onTurnEnded?.({ kind: "aborted" });
            } else {
              callbacks.onTurnEnded?.({ kind: "completed" });
            }
            break;
          }
        }
      });

      let primer = canAppend || resumed || keptGuide ? "" : `${fullInstructions.trim()}\n\n---\n\n`;

      return {
        get sessionId() {
          return session.id ?? null;
        },
        resumed,
        async deliver(prompt: string, inputId: string) {
          const res = await session.deliver(primer + prompt, {
            inputId,
            origin: { kind: "user", source: "raftlite" },
          });
          if (res.landed !== "rejected") {
            primer = "";
            turnOpen = true;
          }
          if (res.landed === "rejected") {
            return { outcome: "rejected", reason: `${res.code}: ${res.reason}` };
          }
          return { outcome: res.landed };
        },
        async abort() {
          await session.abort?.().catch(() => undefined);
        },
        async dispose() {
          disposed = true;
          turnOpen = false;
          await session.dispose().catch(() => undefined);
        },
      };
    },
  };
}
