import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { RealtimeEventBus } from "../core/eventBus.ts";
import { computeWakeTargets } from "../core/router.ts";
import {
  agentHomeDir,
  normalizeChannelName,
  normalizeHandle,
  validateSafeWorkdir,
} from "../core/workspace.ts";
import type { RaftLiteStore } from "../db/store.ts";
import {
  MAX_AGENT_HOPS,
  type ActiveAgentTokenContext,
  type AgentCoordinator,
  type AgentRecord,
  type BootstrapResponse,
  type ChannelRecord,
  type EngineHost,
  type GlobalSearchResponse,
  type MessageRecord,
  type OverviewSnapshot,
  type TaskRecord,
  type TaskStatus,
} from "../shared/types.ts";

export interface AppDeps {
  store: RaftLiteStore;
  engineHost: EngineHost;
  coordinator: AgentCoordinator;
  eventBus: RealtimeEventBus;
  staticDir?: string;
  ownerToken?: string;
  uiSessionSecret?: string;
  allowLan?: boolean;
}

type ErrorStatus = 400 | 401 | 403 | 404 | 409 | 422 | 500;

type Principal =
  | { scope: "owner" }
  | { scope: "assistant"; agent: AgentRecord; ctx: ActiveAgentTokenContext }
  | { scope: "worker"; agent: AgentRecord; ctx: ActiveAgentTokenContext };

const VALID_TASK_STATUSES = new Set<TaskStatus>(["todo", "doing", "done"]);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

function isValidTaskStatus(val: unknown): val is TaskStatus {
  return typeof val === "string" && VALID_TASK_STATUSES.has(val as TaskStatus);
}

function jsonError(
  c: Context,
  status: ErrorStatus,
  error: string,
  hint?: string,
  extra?: Record<string, unknown>,
) {
  return c.json(
    {
      error,
      ...(hint ? { hint } : {}),
      ...(extra ?? {}),
    },
    status,
  );
}

async function readJson<T extends Record<string, unknown>>(c: Context): Promise<T | null> {
  try {
    const raw = await c.req.text();
    if (!raw.trim()) return {} as T;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as T;
    }
    return null;
  } catch {
    return null;
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1", "raftlite.local"]);

function extractHostname(rawHostOrOrigin: string): string {
  const trimmed = rawHostOrOrigin.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.includes("://")) {
    try {
      return new URL(trimmed).hostname.toLowerCase();
    } catch {
      return "";
    }
  }
  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    return closeIdx >= 0 ? trimmed.slice(0, closeIdx + 1) : trimmed;
  }
  const colonIdx = trimmed.indexOf(":");
  return colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

function safeSecretEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

export function createApp(deps: AppDeps): Hono {
  const {
    store,
    engineHost,
    coordinator,
    eventBus,
    staticDir,
    ownerToken,
    uiSessionSecret,
    allowLan = false,
  } = deps;
  const app = new Hono();

  // 1. Global Zero-Trust Localhost & Browser Hardening Headers (No CORS wildcard!)
  app.use("*", async (c, next) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Referrer-Policy", "no-referrer");

    if (!allowLan) {
      const hostHeader = c.req.header("Host");
      if (hostHeader) {
        const hostname = extractHostname(hostHeader);
        if (!LOOPBACK_HOSTS.has(hostname)) {
          return jsonError(
            c,
            403,
            `安全拦截：拒绝非本机回环 Host 请求 (${hostHeader})`,
            "raft-lite 默认仅允许通过 127.0.0.1 或 localhost 访问，防止 DNS Rebinding 攻击。",
          );
        }
      }
    }
    await next();
  });

  // 2. Human UI API Guard (/api/*): blocks cross-origin CSRF, blocks agent tokens, enforces UI session/ownerToken
  app.use("/api/*", async (c, next) => {
    if (c.req.path === "/api/health" && c.req.method === "GET") {
      await next();
      return;
    }

    // Block cross-site browser requests via Fetch Metadata
    const secFetchSite = c.req.header("Sec-Fetch-Site")?.trim().toLowerCase();
    if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
      return jsonError(
        c,
        403,
        "安全拦截：拒绝跨站浏览器请求 (Cross-Site Request Blocked)",
        "仅允许本机 Web 工作台同源调用 /api/*。",
      );
    }

    // Block cross-origin Origin headers
    const originHeader = c.req.header("Origin");
    if (originHeader && !allowLan) {
      const originHost = extractHostname(originHeader);
      if (!LOOPBACK_HOSTS.has(originHost)) {
        return jsonError(
          c,
          403,
          `安全拦截：拒绝跨域 Origin (${originHeader})`,
          "仅允许本机回环源访问。",
        );
      }
    }

    // Never allow Agent tokens (`sk_agent_*`) to bypass RBAC via `/api/*`
    const authHeader = c.req.header("Authorization") ?? "";
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
    const bearerToken = bearerMatch?.[1]?.trim() ?? "";

    if (bearerToken) {
      if (ownerToken && safeSecretEquals(bearerToken, ownerToken)) {
        await next();
        return;
      }
      return jsonError(
        c,
        403,
        "权限隔离：Agent 令牌或无效凭证禁止调用人类 UI 接口 (/api/*)",
        "请改用受 RBAC 管控的 `raftlite` CLI（底层走 /agent-api/*）。",
      );
    }

    const isMutating = c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.method !== "OPTIONS";

    if (uiSessionSecret) {
      const cookieToken = parseCookieValue(c.req.header("Cookie"), "raftlite_ui");
      const hasValidCookie = Boolean(cookieToken && safeSecretEquals(cookieToken, uiSessionSecret));
      const hasUiHeader = c.req.header("X-RaftLite-UI") === "1";

      if (hasValidCookie) {
        if (isMutating && !hasUiHeader) {
          return jsonError(
            c,
            403,
            "安全拦截：缺少同源 UI 请求标识头 (X-RaftLite-UI)",
            "请从 raft-lite 本地页面发起操作，或在脚本中使用 ownerToken。",
          );
        }
        await next();
        return;
      }

      // Allow same-origin browser bootstrap (e.g. local Vite dev proxy or fresh tab) to mint the SameSite=Strict cookie
      if (
        c.req.path === "/api/bootstrap" &&
        c.req.method === "GET" &&
        hasUiHeader &&
        (secFetchSite === "same-origin" || (!secFetchSite && originHeader && LOOPBACK_HOSTS.has(extractHostname(originHeader))))
      ) {
        c.header(
          "Set-Cookie",
          `raftlite_ui=${uiSessionSecret}; HttpOnly; SameSite=Strict; Path=/`,
        );
        await next();
        return;
      }

      return jsonError(
        c,
        401,
        "未授权的本地 API 请求",
        "请通过浏览器打开 raft-lite 本地地址，或在命令行通过 ~/.raftlite/runtime.json 的 ownerToken 鉴权。",
      );
    }

    await next();
  });

  function enrichAgent(agent: AgentRecord): AgentRecord {
    const live = coordinator.getAgentLiveState(agent.id);
    return {
      ...agent,
      status: live.status,
      activityDetail: live.activityDetail,
      lastError: live.lastError,
    };
  }

  function enrichChannel(
    ch: ChannelRecord,
    agentsMap?: Map<string, AgentRecord>,
  ): ChannelRecord & { agentHandles: string[] } {
    const map = agentsMap ?? new Map(store.listAgents(false).map((a) => [a.id, a]));
    const agentHandles = ch.agentIds
      .map((id) => map.get(id)?.handle)
      .filter((h): h is string => Boolean(h));
    return {
      ...ch,
      agentHandles,
    };
  }

  function resolveAgentByHandleOrName(raw: string, includeFiles = false): AgentRecord | null {
    const clean = raw.trim().replace(/^@+/, "");
    if (!clean) return null;
    const direct = store.getAgent(clean, includeFiles);
    if (direct) return direct;
    const lower = clean.toLowerCase();
    const match = store.listAgents(false).find((a) => a.name.trim().toLowerCase() === lower);
    return match ? store.getAgent(match.id, includeFiles) : null;
  }

  function resolveAgentRefs(
    refs: string[],
  ): { ok: true; agentIds: string[] } | { ok: false; error: string; hint: string } {
    const ids: string[] = [];
    const missing: string[] = [];
    const tokens = refs.flatMap((item) => String(item ?? "").split(","));
    for (const raw of tokens) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const ag = resolveAgentByHandleOrName(trimmed, false);
      if (!ag) {
        missing.push(trimmed);
      } else if (!ids.includes(ag.id)) {
        ids.push(ag.id);
      }
    }
    if (missing.length > 0) {
      const existingHandles = store
        .listAgents(false)
        .map((a) => `@${a.handle}`)
        .join(", ");
      return {
        ok: false,
        error: `未找到指定的 Agent: ${missing.join(", ")}`,
        hint: existingHandles
          ? `当前已存在的 Agent: ${existingHandles}。请先运行 raftlite agent list 查看，或使用 raftlite agent create 创建。`
          : "当前尚未创建任何 Agent，请先运行 raftlite agent create 创建成员。",
      };
    }
    return { ok: true, agentIds: ids };
  }

  function withSenderHandle(msg: MessageRecord): MessageRecord & { senderHandle: string } {
    if (msg.senderKind === "human") {
      return { ...msg, senderHandle: "me" };
    }
    if (msg.senderKind === "system") {
      return { ...msg, senderHandle: "system" };
    }
    const ag = store.getAgent(msg.senderId, false);
    return { ...msg, senderHandle: ag?.handle ?? msg.senderId };
  }

  // ==========================================================================
  // Human REST API (/api/*)
  // ==========================================================================

  app.get("/api/health", (c) => {
    return c.json({
      ok: true,
      pid: process.pid,
      homeDir: store.homeDir,
    });
  });

  app.get("/api/bootstrap", async (c) => {
    const channels = store.listChannels();
    const agents = store.listAgents(true).map(enrichAgent);
    const engines = await engineHost.listEngines(false);
    const assistantChannelId = store.getChannel("assistant")?.id ?? null;
    return c.json({ channels, agents, engines, assistantChannelId } satisfies BootstrapResponse);
  });

  app.get("/api/engines", async (c) => {
    const refreshParam = c.req.query("refresh");
    const refresh = refreshParam === "1" || refreshParam === "true";
    const engines = await engineHost.listEngines(refresh);
    return c.json({ engines });
  });

  app.get("/api/engines/:id/models", async (c) => {
    const models = await engineHost.listModels(c.req.param("id"));
    return c.json({ models });
  });

  app.post("/api/engines/:id/credentials", async (c) => {
    const engineId = c.req.param("id");
    const body = await readJson<{ apiKey?: string | null }>(c);
    if (!body) {
      return jsonError(c, 400, "Invalid JSON body");
    }
    if (!engineHost.setEngineApiKey) {
      return jsonError(c, 400, "Engine host does not support setting API keys");
    }
    const updated = await engineHost.setEngineApiKey(engineId, body.apiKey ?? null);
    if (!updated) {
      return jsonError(c, 404, `未知引擎 "${engineId}"`);
    }
    return c.json({ ok: true, engine: updated });
  });

  app.post("/api/assistant/setup", async (c) => {
    const body = await readJson<{
      name?: string;
      handle?: string;
      engine?: string;
      model?: string | null;
      apiKey?: string | null;
      workdir?: string;
      rolePrompt?: string;
    }>(c);
    if (!body || typeof body.engine !== "string" || !body.engine.trim()) {
      return jsonError(
        c,
        400,
        "Assistant engine is required",
        "请选择本机可用的 AI 引擎（如 dsh、claude、codex、kimi、opencode）。",
      );
    }
    const engineId = body.engine.trim();

    if (typeof body.apiKey === "string" && body.apiKey.trim() && engineHost.setEngineApiKey) {
      await engineHost.setEngineApiKey(engineId, body.apiKey.trim());
    }

    let validatedWorkdir: string | undefined;
    if (typeof body.workdir === "string" && body.workdir.trim()) {
      const check = validateSafeWorkdir(body.workdir, store.homeDir);
      if (!check.ok) {
        return jsonError(c, 400, check.error, check.hint);
      }
      validatedWorkdir = check.path;
    }

    const prevAssistant = store.getAssistantAgent(false);
    if (prevAssistant) {
      await coordinator.resetAgentSession(prevAssistant.id);
    }

    // If model was omitted, pick the engine's default model when available
    let resolvedModel = body.model;
    if (resolvedModel === undefined || resolvedModel === "") {
      const models = await engineHost.listModels(engineId).catch(() => []);
      const def = models.find((m) => m.isDefault) ?? models[0];
      resolvedModel = def?.id ?? null;
    }

    const { assistant, channel } = store.setupAssistant({
      name: body.name,
      handle: body.handle,
      engine: engineId,
      model: resolvedModel,
      workdir: validatedWorkdir,
      rolePrompt: body.rolePrompt,
    });
    const enriched = enrichAgent(assistant);
    eventBus.emit({ type: "agent:upserted", agent: enriched });
    eventBus.emit({ type: "channel:upserted", channel });
    const engines = await engineHost.listEngines(false);
    return c.json({ assistant: enriched, channel, engines });
  });

  app.get("/api/agents", (c) => {
    const agents = store.listAgents(true).map(enrichAgent);
    return c.json({ agents });
  });

  app.post("/api/agents", async (c) => {
    const body = await readJson<{
      name?: string;
      handle?: string;
      engine?: string;
      model?: string | null;
      workdir?: string;
      rolePrompt?: string;
      isAssistant?: boolean;
    }>(c);
    if (!body || typeof body.name !== "string" || !body.name.trim()) {
      return jsonError(c, 400, "Agent name is required", "请提供 Agent 显示名称。");
    }
    if (typeof body.engine !== "string" || !body.engine.trim()) {
      return jsonError(c, 400, "Agent engine is required", "请选择 Agent 使用的本地引擎。");
    }

    let validatedWorkdir = "";
    if (typeof body.workdir === "string" && body.workdir.trim()) {
      const check = validateSafeWorkdir(body.workdir, store.homeDir);
      if (!check.ok) {
        return jsonError(c, 400, check.error, check.hint);
      }
      validatedWorkdir = check.path;
    }

    const created = store.createAgent({
      name: body.name,
      handle: body.handle,
      isAssistant: body.isAssistant,
      engine: body.engine,
      model: body.model ?? null,
      workdir: validatedWorkdir,
      rolePrompt: body.rolePrompt,
    });
    const agent = enrichAgent(created);
    eventBus.emit({ type: "agent:upserted", agent });
    if (created.isAssistant) {
      const assistantChannel = store.getChannel("assistant");
      if (assistantChannel) {
        eventBus.emit({ type: "channel:upserted", channel: assistantChannel });
      }
    }
    return c.json({ ...agent, agent }, 201);
  });

  app.patch("/api/agents/:id", async (c) => {
    const existing = store.getAgent(c.req.param("id"), true);
    if (!existing) {
      return jsonError(c, 404, "Agent not found", "未找到对应的 Agent。");
    }

    const body = await readJson<{
      name?: string;
      handle?: string;
      engine?: string;
      model?: string | null;
      workdir?: string;
      rolePrompt?: string;
      isAssistant?: boolean;
    }>(c);
    if (!body) {
      return jsonError(c, 400, "Invalid JSON body", "请求体必须是合法的 JSON 对象。");
    }

    let validatedWorkdir: string | undefined;
    if (typeof body.workdir === "string" && body.workdir.trim()) {
      const check = validateSafeWorkdir(body.workdir, store.homeDir);
      if (!check.ok) {
        return jsonError(c, 400, check.error, check.hint);
      }
      validatedWorkdir = check.path;
    }

    if (body.engine !== undefined && body.engine.trim() !== existing.engine) {
      await coordinator.resetAgentSession(existing.id);
    }

    const updated = store.updateAgent(existing.id, {
      ...body,
      workdir: validatedWorkdir,
    });
    if (!updated) {
      return jsonError(c, 404, "Agent not found", "未找到对应的 Agent。");
    }
    const agent = enrichAgent(updated);
    eventBus.emit({ type: "agent:upserted", agent });
    if (updated.isAssistant) {
      const assistantChannel = store.getChannel("assistant");
      if (assistantChannel) {
        eventBus.emit({ type: "channel:upserted", channel: assistantChannel });
      }
    }
    return c.json({ ...agent, agent });
  });

  app.post("/api/agents/:id/stop", async (c) => {
    const existing = store.getAgent(c.req.param("id"), true);
    if (!existing) {
      return jsonError(c, 404, "Agent not found", "未找到对应的 Agent。");
    }

    const stopped = await coordinator.stopAgentTurn(existing.id);
    const agent = enrichAgent(store.getAgent(existing.id, true)!);
    return c.json({ ok: true, stopped, agent });
  });

  app.post("/api/agents/:id/reset-session", async (c) => {
    const existing = store.getAgent(c.req.param("id"), true);
    if (!existing) {
      return jsonError(c, 404, "Agent not found", "未找到对应的 Agent。");
    }

    await coordinator.resetAgentSession(existing.id);
    store.updateAgentSession(existing.id, null);
    const updated = store.getAgent(existing.id, true)!;
    const agent = enrichAgent(updated);
    eventBus.emit({ type: "agent:upserted", agent });
    return c.json({ ...agent, agent });
  });

  app.delete("/api/agents/:id", async (c) => {
    const existing = store.getAgent(c.req.param("id"), false);
    if (!existing) {
      return jsonError(c, 404, "Agent not found", "未找到对应的 Agent。");
    }

    await coordinator.resetAgentSession(existing.id);
    store.deleteAgent(existing.id);
    eventBus.emit({ type: "agent:deleted", agentId: existing.id });
    return c.json({ ok: true, agentId: existing.id });
  });

  app.get("/api/channels", (c) => {
    return c.json({ channels: store.listChannels() });
  });

  app.post("/api/channels", async (c) => {
    const body = await readJson<{
      name?: string;
      workdir?: string | null;
      agentIds?: string[];
    }>(c);
    if (!body || typeof body.name !== "string" || !body.name.trim()) {
      return jsonError(c, 400, "Channel name is required", "请提供频道名称。");
    }

    let validatedWorkdir: string | null = null;
    if (typeof body.workdir === "string" && body.workdir.trim()) {
      const check = validateSafeWorkdir(body.workdir, store.homeDir);
      if (!check.ok) {
        return jsonError(c, 400, check.error, check.hint);
      }
      validatedWorkdir = check.path;
    }

    const channel = store.createChannel({
      name: body.name,
      workdir: validatedWorkdir,
      agentIds: Array.isArray(body.agentIds) ? body.agentIds : undefined,
    });
    eventBus.emit({ type: "channel:upserted", channel });
    return c.json({ ...channel, channel }, 201);
  });

  app.patch("/api/channels/:id", async (c) => {
    const existing = store.getChannel(c.req.param("id"));
    if (!existing) {
      return jsonError(c, 404, "Channel not found", "未找到对应的频道。");
    }

    const body = await readJson<{
      name?: string;
      workdir?: string | null;
      agentIds?: string[];
    }>(c);
    if (!body) {
      return jsonError(c, 400, "Invalid JSON body", "请求体必须是合法的 JSON 对象。");
    }

    let nextWorkdir: string | null | undefined = undefined;
    if (body.workdir !== undefined) {
      if (body.workdir === null || body.workdir === "" || (typeof body.workdir === "string" && !body.workdir.trim())) {
        nextWorkdir = null;
      } else if (typeof body.workdir === "string") {
        const check = validateSafeWorkdir(body.workdir, store.homeDir);
        if (!check.ok) {
          return jsonError(c, 400, check.error, check.hint);
        }
        nextWorkdir = check.path;
      }
    }

    const channel = store.updateChannel(existing.id, {
      ...body,
      workdir: nextWorkdir,
    })!;
    eventBus.emit({ type: "channel:upserted", channel });
    return c.json({ ...channel, channel });
  });

  app.delete("/api/channels/:id", (c) => {
    const existing = store.getChannel(c.req.param("id"));
    if (!existing) {
      return jsonError(c, 404, "Channel not found", "未找到对应的频道。");
    }

    store.deleteChannel(existing.id);
    eventBus.emit({ type: "channel:deleted", channelId: existing.id });
    return c.json({ ok: true, channelId: existing.id });
  });

  app.get("/api/channels/:id/messages", (c) => {
    const ch = store.getChannel(c.req.param("id"));
    if (!ch) {
      return jsonError(c, 404, "Channel not found", "未找到对应的频道。");
    }
    const rawLimit = Number(c.req.query("limit") ?? 100);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 1000) : 100;
    return c.json({ messages: store.listMessages(ch.id, limit) });
  });

  app.post("/api/channels/:id/messages", async (c) => {
    const ch = store.getChannel(c.req.param("id"));
    if (!ch) {
      return jsonError(c, 404, "Channel not found", "未找到对应的频道。");
    }

    const body = await readJson<{ content?: string; taskId?: string | null }>(c);
    if (!body || typeof body.content !== "string" || !body.content.trim()) {
      return jsonError(c, 400, "Message content is required", "消息内容不能为空。");
    }

    const message = store.insertMessage({
      channelId: ch.id,
      senderKind: "human",
      senderId: "me",
      content: body.content,
      taskId: body.taskId ?? null,
      hops: 0,
    });
    eventBus.emit({ type: "message:created", message });

    const wakes = computeWakeTargets({ store, channelId: ch.id, message });
    for (const wake of wakes) {
      coordinator.enqueueWake(wake);
    }

    return c.json({
      message,
      wokenAgentIds: wakes.map((w) => w.agentId),
    });
  });

  app.get("/api/channels/:id/tasks", (c) => {
    const ch = store.getChannel(c.req.param("id"));
    if (!ch) {
      return jsonError(c, 404, "Channel not found", "未找到对应的频道。");
    }
    return c.json({ tasks: store.listTasks(ch.id) });
  });

  app.post("/api/channels/:id/tasks", async (c) => {
    const ch = store.getChannel(c.req.param("id"));
    if (!ch) {
      return jsonError(c, 404, "Channel not found", "未找到对应的频道。");
    }

    const body = await readJson<{
      title?: string;
      assigneeId?: string | null;
      sourceSeq?: number | null;
      status?: TaskStatus;
      postToChat?: boolean;
    }>(c);
    if (!body || typeof body.title !== "string" || !body.title.trim()) {
      return jsonError(c, 400, "Task title is required", "任务标题不能为空。");
    }
    if (body.status !== undefined && !isValidTaskStatus(body.status)) {
      return jsonError(c, 400, "Invalid task status", "任务状态仅支持 todo、doing 或 done。");
    }

    const assignee = body.assigneeId ? resolveAgentByHandleOrName(body.assigneeId) : null;
    const task = store.createTask({
      channelId: ch.id,
      title: body.title,
      assigneeId: assignee?.id ?? null,
      sourceSeq: body.sourceSeq ?? null,
      status: body.status,
    });
    eventBus.emit({ type: "task:upserted", task });
    const refreshedCh = store.getChannel(ch.id);
    if (refreshedCh) {
      eventBus.emit({ type: "channel:upserted", channel: refreshedCh });
    }

    if (body.sourceSeq) {
      const linkedMsg = store.getMessageBySeq(body.sourceSeq);
      if (linkedMsg) {
        eventBus.emit({ type: "message:created", message: linkedMsg });
      }
      if (assignee) {
        coordinator.enqueueWake({
          agentId: assignee.id,
          channelId: ch.id,
          triggerSeq: linkedMsg?.seq ?? store.getLatestChannelSeq(ch.id),
          triggerHops: 0,
        });
      }
    } else if (body.postToChat !== false) {
      const msg = store.insertMessage({
        channelId: ch.id,
        senderKind: "human",
        senderId: "me",
        content: assignee
          ? `创建任务 #${task.number}: ${task.title} @${assignee.handle}`
          : `创建任务 #${task.number}: ${task.title}`,
        taskId: task.id,
        hops: 0,
      });
      eventBus.emit({ type: "message:created", message: msg });
      if (assignee) {
        coordinator.enqueueWake({
          agentId: assignee.id,
          channelId: ch.id,
          triggerSeq: msg.seq,
          triggerHops: 0,
        });
      }
    } else if (assignee) {
      coordinator.enqueueWake({
        agentId: assignee.id,
        channelId: ch.id,
        triggerSeq: store.getLatestChannelSeq(ch.id),
        triggerHops: 0,
      });
    }

    return c.json({ ...task, task }, 201);
  });

  app.patch("/api/tasks/:taskId", async (c) => {
    const existing = store.getTaskById(c.req.param("taskId"));
    if (!existing) {
      return jsonError(c, 404, "Task not found", "未找到对应的任务。");
    }

    const body = await readJson<{
      title?: string;
      status?: TaskStatus;
      assigneeId?: string | null;
    }>(c);
    if (!body) {
      return jsonError(c, 400, "Invalid JSON body", "请求体必须是合法的 JSON 对象。");
    }
    if (body.status !== undefined && !isValidTaskStatus(body.status)) {
      return jsonError(c, 400, "Invalid task status", "任务状态仅支持 todo、doing 或 done。");
    }

    let resolvedAssigneeId: string | null | undefined;
    if (body.assigneeId === null || body.assigneeId === "") {
      resolvedAssigneeId = null;
    } else if (body.assigneeId !== undefined) {
      const ag = resolveAgentByHandleOrName(body.assigneeId);
      resolvedAssigneeId = ag ? ag.id : body.assigneeId;
    }

    const updated = store.updateTask(existing.id, {
      title: body.title,
      status: body.status,
      assigneeId: resolvedAssigneeId,
    })!;
    eventBus.emit({ type: "task:upserted", task: updated });
    const refreshedCh = store.getChannel(updated.channelId);
    if (refreshedCh) {
      eventBus.emit({ type: "channel:upserted", channel: refreshedCh });
    }

    if (
      updated.assigneeId &&
      updated.assigneeId !== existing.assigneeId &&
      updated.status !== "done"
    ) {
      coordinator.enqueueWake({
        agentId: updated.assigneeId,
        channelId: updated.channelId,
        triggerSeq: store.getLatestChannelSeq(updated.channelId),
        triggerHops: 0,
      });
    }

    return c.json({ ...updated, task: updated });
  });

  app.get("/api/tasks/:taskId/logs", (c) => {
    const existing = store.getTaskById(c.req.param("taskId"));
    if (!existing) {
      return jsonError(c, 404, "Task not found", "未找到对应的任务。");
    }
    return c.json({ logs: store.listTaskLogs(existing.id) });
  });

  app.get("/api/search", (c) => {
    const q = (c.req.query("q") ?? c.req.query("query") ?? "").trim();
    const rawChannel = c.req.query("channel")?.trim();
    let channelIds: string[] | undefined;
    if (rawChannel) {
      const ch = store.getChannel(rawChannel);
      if (!ch) {
        return jsonError(c, 404, `Channel not found: ${rawChannel}`, "请检查频道 ID 或名称是否正确。");
      }
      channelIds = [ch.id];
    }
    const rawLimit = Number(c.req.query("limit") ?? 20);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 100) : 20;
    const hits = store.searchMessages({ query: q, channelIds, limit });
    const tasks = store.searchTasks({ query: q, channelIds, limit: Math.min(limit, 20) });
    return c.json({
      query: q,
      hits,
      messages: hits,
      tasks,
    } satisfies GlobalSearchResponse & { hits: typeof hits });
  });

  app.get("/api/events", (c) => {
    const rawLastId = c.req.header("Last-Event-ID") ?? c.req.query("since") ?? "";
    const parsedLastId = Number(rawLastId.trim());

    return streamSSE(c, async (stream) => {
      let closed = false;

      // Replay missed events if reconnecting with Last-Event-ID / ?since=
      if (Number.isFinite(parsedLastId) && parsedLastId > 0) {
        const replay = eventBus.replaySince(parsedLastId);
        if (replay.gap) {
          await stream
            .writeSSE({
              id: String(eventBus.latestId),
              data: JSON.stringify({ type: "sync:required" }),
            })
            .catch(() => {});
        } else {
          for (const item of replay.events) {
            if (closed) break;
            await stream
              .writeSSE({
                id: String(item.id),
                data: JSON.stringify(item.event),
              })
              .catch(() => {});
          }
        }
      }

      const unsubscribe = eventBus.subscribe((event, eventId) => {
        if (closed) return;
        void stream
          .writeSSE({
            id: String(eventId),
            data: JSON.stringify(event),
          })
          .catch(() => {});
      });

      const keepAliveTimer = setInterval(() => {
        if (closed) return;
        void stream.write(": keepalive\n\n").catch(() => {});
      }, 15_000);
      keepAliveTimer.unref?.();

      await new Promise<void>((resolvePromise) => {
        stream.onAbort(() => {
          closed = true;
          clearInterval(keepAliveTimer);
          unsubscribe();
          resolvePromise();
        });
      });
    });
  });

  // ==========================================================================
  // 3-Tier AI-Native Control & Collaboration API (/agent-api/*)
  // ==========================================================================

  function authenticatePrincipal(c: Context): Principal | null {
    const authHeader = c.req.header("Authorization") ?? "";
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    const token = match[1]!.trim();
    if (!token) return null;

    if (ownerToken && token === ownerToken) {
      return { scope: "owner" };
    }

    const ctx = coordinator.resolveAgentToken(token);
    if (!ctx) return null;
    const agent = store.getAgent(ctx.agentId, false);
    if (!agent) return null;

    if (agent.isAssistant) {
      return { scope: "assistant", agent, ctx };
    }
    return { scope: "worker", agent, ctx };
  }

  function unauthorizedResponse(c: Context) {
    return jsonError(
      c,
      401,
      "unauthorized: 未提供或无效的访问凭证",
      "请检查环境变量 RAFTLITE_TOKEN 是否有效，或确认本地 Raft Lite 服务正在运行。",
    );
  }

  function requireControlScope(c: Context, principal: Principal): Response | null {
    if (principal.scope === "owner" || principal.scope === "assistant") {
      return null;
    }
    return jsonError(
      c,
      403,
      `权限不足: 普通成员 Agent (@${principal.agent.handle}) 无权执行平台编排管理操作。`,
      "仅全局主助手 (@assistant) 或本机管理员终端可执行 engine / agent / channel 管理命令。",
    );
  }

  function canAccessChannel(principal: Principal, channelId: string): boolean {
    if (principal.scope === "owner" || principal.scope === "assistant") {
      return true;
    }
    return store.isAgentInChannel(channelId, principal.agent.id);
  }

  function denyChannelAccess(
    c: Context,
    principal: Extract<Principal, { scope: "worker" }>,
    ch: ChannelRecord,
  ) {
    const joined = store.listChannelsForAgent(principal.agent.id).map((item) => `#${item.name}`);
    const hint =
      joined.length > 0
        ? `你当前所属的频道为: ${joined.join(", ")}。请改用上述频道，或联系全局主助手将 @${principal.agent.handle} 加入 #${ch.name}。`
        : `你当前尚未加入任何频道。请联系全局主助手或本机管理员将 @${principal.agent.handle} 加入 #${ch.name}。`;
    return jsonError(
      c,
      403,
      `权限不足: @${principal.agent.handle} 不是频道 #${ch.name} 的成员，无法访问该频道。`,
      hint,
    );
  }

  function visibleChannelHint(principal: Principal): string {
    const list =
      principal.scope === "worker"
        ? store.listChannelsForAgent(principal.agent.id)
        : store.listChannels();
    const names = list.map((ch) => `#${ch.name}`).join(", ");
    return names
      ? `当前可访问的频道: ${names}。可运行 raftlite channel list 查看。`
      : "当前尚无可用频道，请先运行 raftlite channel create 创建频道。";
  }

  function resolvePrincipalChannel(
    c: Context,
    rawChannel: string | undefined | null,
    principal: Principal,
  ): { channel: ChannelRecord } | { response: Response } {
    const fallback = principal.scope === "owner" ? undefined : principal.ctx.defaultChannelId;
    const target = rawChannel?.trim() || fallback;
    if (!target) {
      return {
        response: jsonError(
          c,
          400,
          "缺少目标频道参数 (Channel is required, pass --channel <#name>)",
          `请通过 --channel <#频道名> 指定频道。${visibleChannelHint(principal)}`,
        ),
      };
    }
    const ch = store.getChannel(target);
    if (!ch) {
      return {
        response: jsonError(
          c,
          404,
          `未找到频道 "${target}" (Channel not found: ${target})`,
          visibleChannelHint(principal),
        ),
      };
    }
    if (!canAccessChannel(principal, ch.id) && principal.scope === "worker") {
      return { response: denyChannelAccess(c, principal, ch) };
    }
    return { channel: ch };
  }

  function resolveTaskForPrincipal(
    c: Context,
    numOrId: string,
    rawChannel: string | undefined | null,
    principal: Principal,
  ): { task: TaskRecord } | { response: Response } {
    const cleanRef = numOrId.trim().replace(/^#+/, "");
    const fallbackChannel = principal.scope === "owner" ? undefined : principal.ctx.defaultChannelId;
    const effectiveChannel = rawChannel?.trim() || fallbackChannel;

    let existing: TaskRecord | null = null;
    if (effectiveChannel) {
      const ch = store.getChannel(effectiveChannel);
      if (!ch && rawChannel?.trim()) {
        return {
          response: jsonError(
            c,
            404,
            `未找到频道 "${rawChannel}" (Channel not found: ${rawChannel})`,
            visibleChannelHint(principal),
          ),
        };
      }
      if (ch) {
        existing = store.getTaskByChannelAndNumber(ch.id, cleanRef);
      }
    }
    if (!existing) {
      existing = store.getTaskById(cleanRef);
    }
    if (!existing && !rawChannel?.trim()) {
      const candidates =
        principal.scope === "worker"
          ? store.listChannelsForAgent(principal.agent.id)
          : store.listChannels();
      if (candidates.length === 1) {
        existing = store.getTaskByChannelAndNumber(candidates[0]!.id, cleanRef);
      }
    }

    if (!existing) {
      return {
        response: jsonError(
          c,
          404,
          `未找到任务 "${numOrId}" (Task not found: ${numOrId})`,
          "若按频道内编号（如 1、2）查找，请附加 --channel <#频道名>；或运行 raftlite task list 查看任务列表。",
        ),
      };
    }

    const taskCh = store.getChannel(existing.channelId);
    if (taskCh && !canAccessChannel(principal, taskCh.id) && principal.scope === "worker") {
      return { response: denyChannelAccess(c, principal, taskCh) };
    }

    return { task: existing };
  }

  // --------------------------------------------------------------------------
  // Overview & Engine Introspection
  // --------------------------------------------------------------------------

  app.get("/agent-api/overview", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const engineList = await engineHost.listEngines(false);
    const installedIds = engineList.filter((e) => e.available).map((e) => e.id);
    const readyIds = engineList.filter((e) => e.available && e.authenticated).map((e) => e.id);

    const rawAssistant = store.getAssistantAgent(false);
    let assistantSummary: OverviewSnapshot["assistant"] = null;
    if (rawAssistant) {
      const live = coordinator.getAgentLiveState(rawAssistant.id);
      const assistantCh = store.getChannel("assistant");
      assistantSummary = {
        id: rawAssistant.id,
        handle: rawAssistant.handle,
        name: rawAssistant.name,
        engine: rawAssistant.engine,
        model: rawAssistant.model,
        status: live.status,
        lastError: live.lastError,
        channelId: assistantCh?.id ?? null,
      };
    }

    const allAgents = store.listAgents(false);
    const agentsById = new Map(allAgents.map((a) => [a.id, a]));

    const rawChannels =
      principal.scope === "worker"
        ? store.listChannelsForAgent(principal.agent.id)
        : store.listChannels();

    let visibleAgents = allAgents;
    if (principal.scope === "worker") {
      const teammateIds = new Set<string>([principal.agent.id]);
      for (const ch of rawChannels) {
        for (const aid of ch.agentIds) {
          teammateIds.add(aid);
        }
      }
      visibleAgents = allAgents.filter((a) => teammateIds.has(a.id));
    }

    const snapshot: OverviewSnapshot = {
      scope: principal.scope,
      engines: {
        readyCount: readyIds.length,
        readyIds,
        installedIds,
        totalCount: engineList.length,
      },
      assistant: assistantSummary,
      agents: visibleAgents.map((a) => {
        const live = coordinator.getAgentLiveState(a.id);
        return {
          id: a.id,
          handle: a.handle,
          name: a.name,
          isAssistant: Boolean(a.isAssistant),
          engine: a.engine,
          model: a.model,
          workdir: a.workdir,
          status: live.status,
          activityDetail: live.activityDetail,
          lastError: live.lastError,
        };
      }),
      channels: rawChannels.map((ch) => {
        const chTasks = store.listTasks(ch.id);
        const counts = { todo: 0, doing: 0, done: 0 };
        for (const t of chTasks) {
          if (t.status === "todo") counts.todo++;
          else if (t.status === "doing") counts.doing++;
          else if (t.status === "done") counts.done++;
        }
        return {
          id: ch.id,
          name: ch.name,
          isDirect: Boolean(ch.isDirect),
          workdir: ch.workdir,
          agentHandles: ch.agentIds
            .map((id) => agentsById.get(id)?.handle)
            .filter((h): h is string => Boolean(h)),
          tasks: counts,
          latestSeq: store.getLatestChannelSeq(ch.id),
        };
      }),
    };

    return c.json(snapshot);
  });

  app.get("/agent-api/engines", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);
    const denied = requireControlScope(c, principal);
    if (denied) return denied;

    const refreshParam = c.req.query("refresh");
    const refresh = refreshParam === "1" || refreshParam === "true";
    const engines = await engineHost.listEngines(refresh);
    return c.json({ engines });
  });

  app.get("/agent-api/engines/:id/models", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);
    const denied = requireControlScope(c, principal);
    if (denied) return denied;

    const engineId = c.req.param("id").trim();
    const engines = await engineHost.listEngines(false);
    if (engines.length > 0 && !engines.some((e) => e.id === engineId)) {
      const availableIds = engines.map((e) => e.id).join(", ");
      return jsonError(
        c,
        404,
        `未知引擎 "${engineId}"`,
        `可选引擎 ID: ${availableIds || "无"}。请先运行 raftlite engine list 查看本机引擎列表。`,
      );
    }

    const models = await engineHost.listModels(engineId);
    return c.json({ engineId, models });
  });

  // --------------------------------------------------------------------------
  // Agent Lifecycle Management
  // --------------------------------------------------------------------------

  app.get("/agent-api/agents", (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    if (principal.scope === "worker") {
      const joined = store.listChannelsForAgent(principal.agent.id);
      const teammateIds = new Set<string>([principal.agent.id]);
      for (const ch of joined) {
        for (const id of ch.agentIds) {
          teammateIds.add(id);
        }
      }
      const agents = store
        .listAgents(true)
        .filter((a) => teammateIds.has(a.id))
        .map(enrichAgent);
      return c.json({ agents });
    }

    return c.json({ agents: store.listAgents(true).map(enrichAgent) });
  });

  app.get("/agent-api/agents/:idOrHandle", (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const raw = c.req.param("idOrHandle");
    const ag = resolveAgentByHandleOrName(raw, true);
    if (!ag) {
      const handles = store
        .listAgents(false)
        .map((a) => `@${a.handle}`)
        .join(", ");
      return jsonError(
        c,
        404,
        `未找到 Agent "${raw}"`,
        handles ? `当前已有 Agent: ${handles}。可运行 raftlite agent list 查看。` : "当前尚未创建任何 Agent。",
      );
    }

    return c.json({ agent: enrichAgent(ag) });
  });

  app.post("/agent-api/agents", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);
    const denied = requireControlScope(c, principal);
    if (denied) return denied;

    const body = await readJson<{
      name?: string;
      handle?: string;
      engine?: string;
      model?: string | null;
      workdir?: string;
      rolePrompt?: string;
      isAssistant?: boolean;
      strict?: boolean;
    }>(c);

    if (!body || typeof body.name !== "string" || !body.name.trim()) {
      return jsonError(
        c,
        400,
        "缺少必填参数: Agent 名称 (name)",
        '请提供 --name，例如: raftlite agent create --name "阿杰" --handle ajie --engine claude',
      );
    }
    if (typeof body.engine !== "string" || !body.engine.trim()) {
      return jsonError(
        c,
        400,
        "缺少必填参数: 引擎 ID (engine)",
        "请先运行 raftlite engine list 查看可用引擎，并通过 --engine <id> 指定。",
      );
    }

    const desiredHandle = normalizeHandle(body.handle || body.name);
    const existing =
      store.listAgents(true).find((a) => a.handle === desiredHandle) ??
      (!body.handle?.trim()
        ? store.listAgents(true).find((a) => a.name.trim().toLowerCase() === body.name!.trim().toLowerCase())
        : undefined);

    if (existing) {
      if (!body.strict) {
        return c.json({
          ok: true,
          existed: true,
          agent: enrichAgent(existing),
          hint: `Agent @${existing.handle} 已存在，直接返回现有配置；如需修改请运行 raftlite agent update @${existing.handle}。`,
        });
      }
      return jsonError(
        c,
        409,
        `Agent @${existing.handle} 已存在`,
        `如需修改请运行 raftlite agent update @${existing.handle}，或使用其他 --handle。`,
      );
    }

    let resolvedWorkdir = agentHomeDir(store.homeDir, desiredHandle);
    if (typeof body.workdir === "string" && body.workdir.trim()) {
      const check = validateSafeWorkdir(body.workdir, store.homeDir);
      if (!check.ok) {
        return jsonError(c, 400, check.error, check.hint);
      }
      resolvedWorkdir = check.path;
    }

    const engineId = body.engine.trim();
    const engines = await engineHost.listEngines(false);
    if (engines.length > 0 && !engines.some((e) => e.id === engineId)) {
      const readyIds = engines.filter((e) => e.available && e.authenticated).map((e) => e.id);
      return jsonError(
        c,
        400,
        `未知引擎 "${engineId}"`,
        `本机已识别就绪的引擎: ${readyIds.join(", ") || "无"}。请先运行 raftlite engine list 查看可用引擎。`,
      );
    }

    const created = store.createAgent({
      name: body.name,
      handle: desiredHandle,
      isAssistant: body.isAssistant,
      engine: engineId,
      model: body.model ?? null,
      workdir: resolvedWorkdir,
      rolePrompt: body.rolePrompt,
    });
    const agent = enrichAgent(created);
    eventBus.emit({ type: "agent:upserted", agent });
    if (created.isAssistant) {
      const assistantChannel = store.getChannel("assistant");
      if (assistantChannel) {
        eventBus.emit({ type: "channel:upserted", channel: assistantChannel });
      }
    }

    return c.json({ ok: true, existed: false, agent }, 201);
  });

  app.patch("/agent-api/agents/:idOrHandle", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);
    const denied = requireControlScope(c, principal);
    if (denied) return denied;

    const raw = c.req.param("idOrHandle");
    const existing = resolveAgentByHandleOrName(raw, true);
    if (!existing) {
      const handles = store
        .listAgents(false)
        .map((a) => `@${a.handle}`)
        .join(", ");
      return jsonError(
        c,
        404,
        `未找到 Agent "${raw}"`,
        handles ? `当前已有 Agent: ${handles}。可运行 raftlite agent list 查看。` : "当前尚未创建任何 Agent。",
      );
    }

    const body = await readJson<{
      name?: string;
      engine?: string;
      model?: string | null;
      workdir?: string;
      rolePrompt?: string;
      isAssistant?: boolean;
    }>(c);
    if (!body) {
      return jsonError(c, 400, "无效的 JSON 请求体", "请传入合法的 JSON 参数对象。");
    }

    let validatedWorkdir: string | undefined;
    if (body.workdir !== undefined) {
      if (typeof body.workdir !== "string" || !body.workdir.trim()) {
        const check = validateSafeWorkdir(String(body.workdir ?? ""), store.homeDir);
        if (!check.ok) {
          return jsonError(c, 400, check.error, check.hint);
        }
      } else {
        const check = validateSafeWorkdir(body.workdir, store.homeDir);
        if (!check.ok) {
          return jsonError(c, 400, check.error, check.hint);
        }
        validatedWorkdir = check.path;
      }
    }

    if (body.engine !== undefined) {
      const nextEngine = String(body.engine).trim();
      if (!nextEngine) {
        return jsonError(c, 400, "引擎名称不能为空", "请先运行 raftlite engine list 查看可用引擎。");
      }
      const engines = await engineHost.listEngines(false);
      if (engines.length > 0 && !engines.some((e) => e.id === nextEngine)) {
        const readyIds = engines.filter((e) => e.available && e.authenticated).map((e) => e.id);
        return jsonError(
          c,
          400,
          `未知引擎 "${nextEngine}"`,
          `本机已识别就绪的引擎: ${readyIds.join(", ") || "无"}。请先运行 raftlite engine list 查看可用引擎。`,
        );
      }
      if (nextEngine !== existing.engine) {
        await coordinator.resetAgentSession(existing.id);
      }
    }

    const updated = store.updateAgent(existing.id, {
      name: body.name,
      engine: body.engine,
      model: body.model,
      workdir: validatedWorkdir,
      rolePrompt: body.rolePrompt,
      isAssistant: body.isAssistant,
    })!;
    const agent = enrichAgent(updated);
    eventBus.emit({ type: "agent:upserted", agent });
    if (updated.isAssistant) {
      const assistantChannel = store.getChannel("assistant");
      if (assistantChannel) {
        eventBus.emit({ type: "channel:upserted", channel: assistantChannel });
      }
    }

    return c.json({ ok: true, agent });
  });

  app.post("/agent-api/agents/:idOrHandle/stop", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);
    const denied = requireControlScope(c, principal);
    if (denied) return denied;

    const raw = c.req.param("idOrHandle");
    const target = resolveAgentByHandleOrName(raw, true);
    if (!target) {
      const handles = store
        .listAgents(false)
        .map((a) => `@${a.handle}`)
        .join(", ");
      return jsonError(
        c,
        404,
        `未找到 Agent "${raw}"`,
        handles ? `当前已有 Agent: ${handles}。` : "当前尚未创建任何 Agent。",
      );
    }

    const stopped = await coordinator.stopAgentTurn(target.id);
    const agent = enrichAgent(store.getAgent(target.id, true)!);
    return c.json({ ok: true, stopped, agent });
  });

  app.post("/agent-api/agents/:idOrHandle/reset", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);
    const denied = requireControlScope(c, principal);
    if (denied) return denied;

    const raw = c.req.param("idOrHandle");
    const target = resolveAgentByHandleOrName(raw, true);
    if (!target) {
      const handles = store
        .listAgents(false)
        .map((a) => `@${a.handle}`)
        .join(", ");
      return jsonError(
        c,
        404,
        `未找到 Agent "${raw}"`,
        handles ? `当前已有 Agent: ${handles}。` : "当前尚未创建任何 Agent。",
      );
    }

    await coordinator.resetAgentSession(target.id);
    store.updateAgentSession(target.id, null);
    const agent = enrichAgent(store.getAgent(target.id, true)!);
    eventBus.emit({ type: "agent:upserted", agent });
    return c.json({ ok: true, agent });
  });

  app.delete("/agent-api/agents/:idOrHandle", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);
    const denied = requireControlScope(c, principal);
    if (denied) return denied;

    const raw = c.req.param("idOrHandle");
    const target = resolveAgentByHandleOrName(raw, false);
    if (!target) {
      const handles = store
        .listAgents(false)
        .map((a) => `@${a.handle}`)
        .join(", ");
      return jsonError(
        c,
        404,
        `未找到 Agent "${raw}"`,
        handles ? `当前已有 Agent: ${handles}。` : "当前尚未创建任何 Agent。",
      );
    }

    if (principal.scope !== "owner") {
      return jsonError(
        c,
        403,
        `安全拦截: 删除 Agent "@${target.handle}" 需要本机管理员确认。`,
        `请先在对话中向用户确认；确认后由用户在界面删除，或在终端运行 raftlite agent delete @${target.handle} --yes。`,
        { code: "CONFIRM_REQUIRED" },
      );
    }

    const yes = c.req.query("yes");
    if (yes !== "1" && yes !== "true") {
      return jsonError(
        c,
        400,
        "删除操作需要显式确认参数",
        `请附加 --yes 参数执行: raftlite agent delete @${target.handle} --yes`,
      );
    }

    await coordinator.resetAgentSession(target.id);
    store.deleteAgent(target.id);
    eventBus.emit({ type: "agent:deleted", agentId: target.id });
    return c.json({ ok: true, deletedId: target.id });
  });

  // --------------------------------------------------------------------------
  // Channel & Team Roster Management
  // --------------------------------------------------------------------------

  app.get("/agent-api/channels", (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const agentsMap = new Map(store.listAgents(false).map((a) => [a.id, a]));
    const raw =
      principal.scope === "worker"
        ? store.listChannelsForAgent(principal.agent.id)
        : store.listChannels();
    return c.json({ channels: raw.map((ch) => enrichChannel(ch, agentsMap)) });
  });

  app.get("/agent-api/channels/:idOrName", (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const raw = c.req.param("idOrName");
    const ch = store.getChannel(raw);
    if (!ch) {
      return jsonError(
        c,
        404,
        `未找到频道 "${raw}"`,
        visibleChannelHint(principal),
      );
    }
    if (!canAccessChannel(principal, ch.id) && principal.scope === "worker") {
      return denyChannelAccess(c, principal, ch);
    }

    return c.json({ channel: enrichChannel(ch) });
  });

  app.post("/agent-api/channels", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);
    const denied = requireControlScope(c, principal);
    if (denied) return denied;

    const body = await readJson<{
      name?: string;
      workdir?: string | null;
      agents?: string[];
      agentIds?: string[];
      strict?: boolean;
    }>(c);
    if (!body || typeof body.name !== "string" || !body.name.trim()) {
      return jsonError(
        c,
        400,
        "缺少必填参数: 频道名称 (name)",
        "请提供 --name，例如: raftlite channel create --name backend --agents \"@ajie,@xiaomei\"",
      );
    }

    const desiredName = normalizeChannelName(body.name);
    const existing = store.getChannel(desiredName);
    if (existing && existing.name === desiredName) {
      if (!body.strict) {
        return c.json({
          ok: true,
          existed: true,
          channel: enrichChannel(existing),
          hint: `频道 #${existing.name} 已存在；如需增减成员请运行 raftlite channel update "#${existing.name}" --add @handle。`,
        });
      }
      return jsonError(
        c,
        409,
        `频道 #${existing.name} 已存在`,
        `如需增减成员请运行 raftlite channel update "#${existing.name}" --add @handle。`,
      );
    }

    let validatedWorkdir: string | null = null;
    if (typeof body.workdir === "string" && body.workdir.trim()) {
      const check = validateSafeWorkdir(body.workdir, store.homeDir);
      if (!check.ok) {
        return jsonError(c, 400, check.error, check.hint);
      }
      validatedWorkdir = check.path;
    }

    const rawAgentRefs = body.agents ?? body.agentIds ?? [];
    const resolvedRefs = resolveAgentRefs(rawAgentRefs);
    if (!resolvedRefs.ok) {
      return jsonError(c, 400, resolvedRefs.error, resolvedRefs.hint);
    }

    const created = store.createChannel({
      name: desiredName,
      workdir: validatedWorkdir,
      agentIds: resolvedRefs.agentIds,
    });
    eventBus.emit({ type: "channel:upserted", channel: created });
    return c.json({ ok: true, existed: false, channel: enrichChannel(created) }, 201);
  });

  app.patch("/agent-api/channels/:idOrName", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);
    const denied = requireControlScope(c, principal);
    if (denied) return denied;

    const raw = c.req.param("idOrName");
    const existing = store.getChannel(raw);
    if (!existing) {
      return jsonError(c, 404, `未找到频道 "${raw}"`, visibleChannelHint(principal));
    }

    const body = await readJson<{
      name?: string;
      workdir?: string | null;
      agents?: string[];
      addAgents?: string[];
      removeAgents?: string[];
    }>(c);
    if (!body) {
      return jsonError(c, 400, "无效的 JSON 请求体", "请传入合法的 JSON 参数对象。");
    }

    let nextWorkdir: string | null | undefined = undefined;
    if (body.workdir !== undefined) {
      if (body.workdir === null || body.workdir === "" || (typeof body.workdir === "string" && !body.workdir.trim())) {
        nextWorkdir = null;
      } else if (typeof body.workdir === "string") {
        const check = validateSafeWorkdir(body.workdir, store.homeDir);
        if (!check.ok) {
          return jsonError(c, 400, check.error, check.hint);
        }
        nextWorkdir = check.path;
      } else {
        return jsonError(c, 400, "无效的工作目录格式", "workdir 必须是合法路径字符串或 null。");
      }
    }

    if (body.name !== undefined) {
      const nextName = normalizeChannelName(body.name);
      const conflict = store.getChannel(nextName);
      if (conflict && conflict.id !== existing.id) {
        return jsonError(c, 409, `频道 #${nextName} 已存在`, "请使用其他频道名称。");
      }
    }

    let nextAgentIds: string[] | undefined = undefined;
    if (Array.isArray(body.agents)) {
      const res = resolveAgentRefs(body.agents);
      if (!res.ok) return jsonError(c, 400, res.error, res.hint);
      nextAgentIds = res.agentIds;
    } else if (Array.isArray(body.addAgents) || Array.isArray(body.removeAgents)) {
      const set = new Set<string>(existing.agentIds);
      if (Array.isArray(body.addAgents) && body.addAgents.length > 0) {
        const addRes = resolveAgentRefs(body.addAgents);
        if (!addRes.ok) return jsonError(c, 400, addRes.error, addRes.hint);
        for (const id of addRes.agentIds) set.add(id);
      }
      if (Array.isArray(body.removeAgents) && body.removeAgents.length > 0) {
        const remRes = resolveAgentRefs(body.removeAgents);
        if (!remRes.ok) return jsonError(c, 400, remRes.error, remRes.hint);
        for (const id of remRes.agentIds) set.delete(id);
      }
      nextAgentIds = [...set];
    }

    const updated = store.updateChannel(existing.id, {
      name: body.name,
      workdir: nextWorkdir,
      agentIds: nextAgentIds,
    })!;
    eventBus.emit({ type: "channel:upserted", channel: updated });
    return c.json({ ok: true, channel: enrichChannel(updated) });
  });

  app.delete("/agent-api/channels/:idOrName", (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);
    const denied = requireControlScope(c, principal);
    if (denied) return denied;

    const raw = c.req.param("idOrName");
    const target = store.getChannel(raw);
    if (!target) {
      return jsonError(c, 404, `未找到频道 "${raw}"`, visibleChannelHint(principal));
    }

    if (principal.scope !== "owner") {
      return jsonError(
        c,
        403,
        `安全拦截: 删除频道 "#${target.name}" 需要本机管理员确认。`,
        `请先在对话中向用户确认；确认后由用户在界面删除，或在终端运行 raftlite channel delete "#${target.name}" --yes。`,
        { code: "CONFIRM_REQUIRED" },
      );
    }

    const yes = c.req.query("yes");
    if (yes !== "1" && yes !== "true") {
      return jsonError(
        c,
        400,
        "删除操作需要显式确认参数",
        `请附加 --yes 参数执行: raftlite channel delete "#${target.name}" --yes`,
      );
    }

    store.deleteChannel(target.id);
    eventBus.emit({ type: "channel:deleted", channelId: target.id });
    return c.json({ ok: true, deletedId: target.id });
  });

  // --------------------------------------------------------------------------
  // Messages (Read / Send with Held-Draft Gate) & Search
  // --------------------------------------------------------------------------

  app.get("/agent-api/read", (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const resolved = resolvePrincipalChannel(c, c.req.query("channel"), principal);
    if ("response" in resolved) return resolved.response;
    const ch = resolved.channel;

    const rawLimit = Number(c.req.query("limit") ?? 20);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 500) : 20;
    const rawMessages = store.listMessages(ch.id, limit);

    if (principal.scope !== "owner") {
      const latestSeq =
        rawMessages.length > 0
          ? rawMessages[rawMessages.length - 1]!.seq
          : store.getLatestChannelSeq(ch.id);
      store.advanceAgentReadCursor(ch.id, principal.agent.id, latestSeq);
    }

    return c.json({
      channel: ch,
      messages: rawMessages.map(withSenderHandle),
    });
  });

  app.post("/agent-api/send", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const body = await readJson<{
      channel?: string;
      content?: string;
      taskNumberOrId?: string | number;
      force?: boolean;
    }>(c);
    if (!body || typeof body.content !== "string" || !body.content.trim()) {
      return jsonError(
        c,
        400,
        "消息内容不能为空 (Message content is required)",
        '请传入消息正文，或通过 heredoc 传入多行消息: raftlite send --channel "#频道" <<\'EOF\' ... EOF',
      );
    }

    const resolved = resolvePrincipalChannel(c, body.channel, principal);
    if ("response" in resolved) return resolved.response;
    const ch = resolved.channel;

    let linkedTask: TaskRecord | null = null;
    if (
      body.taskNumberOrId !== undefined &&
      body.taskNumberOrId !== null &&
      String(body.taskNumberOrId).trim() !== ""
    ) {
      linkedTask = store.getTaskByChannelAndNumber(ch.id, body.taskNumberOrId);
    }

    if (principal.scope === "owner") {
      const message = store.insertMessage({
        channelId: ch.id,
        senderKind: "human",
        senderId: "me",
        content: body.content,
        taskId: linkedTask?.id ?? null,
        hops: 0,
      });
      eventBus.emit({ type: "message:created", message });

      const wakes = computeWakeTargets({ store, channelId: ch.id, message });
      for (const wake of wakes) {
        coordinator.enqueueWake(wake);
      }

      return c.json({
        ok: true,
        message: withSenderHandle(message),
        wokenAgentIds: wakes.map((w) => w.agentId),
      });
    }

    const { agent, ctx } = principal;
    const wasMember = store.isAgentInChannel(ch.id, agent.id);
    const prevAgentIds = [...ch.agentIds];

    // Held-Draft Freshness Gate (only when agent is a member of the target channel)
    if (!body.force && wasMember) {
      const unseen = store.getUnseenMessagesForAgent(ch.id, agent.id);
      if (unseen.length > 0) {
        return c.json(
          {
            held: true,
            unseenCount: unseen.length,
            unseen: unseen.map(withSenderHandle),
            hint: `检测到 ${unseen.length} 条你尚未读取的新消息。请先运行 raftlite read --channel "#${ch.name}" 查看上下文，再决定调整回复或加 --force 发送。`,
          },
          409,
        );
      }
    }

    const nextHops =
      principal.scope === "assistant" && ch.id !== ctx.defaultChannelId
        ? 1
        : ctx.triggerHops + 1;

    const message = store.insertMessage({
      channelId: ch.id,
      senderKind: "agent",
      senderId: agent.id,
      content: body.content,
      taskId: linkedTask?.id ?? null,
      hops: nextHops,
    });
    if (!wasMember) {
      store.setChannelAgents(ch.id, prevAgentIds);
    }

    eventBus.emit({ type: "message:created", message });

    const wakes = computeWakeTargets({ store, channelId: ch.id, message });
    for (const wake of wakes) {
      coordinator.enqueueWake(wake);
    }

    return c.json({
      ok: true,
      message: withSenderHandle(message),
      wokenAgentIds: wakes.map((w) => w.agentId),
    });
  });

  app.get("/agent-api/search", (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const query = (c.req.query("q") ?? c.req.query("query") ?? "").trim();
    if (!query) {
      return jsonError(
        c,
        400,
        "搜索关键词不能为空 (Search query 'q' is required)",
        '示例: raftlite search "关键词" --channel "#频道名"',
      );
    }

    const rawChannel = c.req.query("channel")?.trim();
    let channelIds: string[] | undefined;
    if (rawChannel) {
      const ch = store.getChannel(rawChannel);
      if (!ch) {
        return jsonError(c, 404, `未找到频道 "${rawChannel}"`, visibleChannelHint(principal));
      }
      if (!canAccessChannel(principal, ch.id) && principal.scope === "worker") {
        return denyChannelAccess(c, principal, ch);
      }
      channelIds = [ch.id];
    } else if (principal.scope === "worker") {
      channelIds = store.listChannelsForAgent(principal.agent.id).map((item) => item.id);
    }

    const rawLimit = Number(c.req.query("limit") ?? 20);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 100) : 20;
    const hits = store.searchMessages({ query, channelIds, limit });
    return c.json({ ok: true, query, hits });
  });

  // --------------------------------------------------------------------------
  // Tasks & Execution Trace Logs
  // --------------------------------------------------------------------------

  app.get("/agent-api/tasks", (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const allParam = c.req.query("all");
    const wantAll = allParam === "1" || allParam === "true";
    const rawChannel = c.req.query("channel");
    const rawStatus = c.req.query("status");
    const rawAssignee = c.req.query("assignee");

    if (rawStatus !== undefined && rawStatus !== "" && !isValidTaskStatus(rawStatus)) {
      return jsonError(
        c,
        400,
        `无效的任务状态 "${rawStatus}"`,
        "合法状态仅限: todo | doing | done。",
      );
    }
    const statusFilter = rawStatus ? (rawStatus as TaskStatus) : undefined;

    let assigneeIdFilter: string | undefined;
    if (rawAssignee && rawAssignee.trim()) {
      const ag = resolveAgentByHandleOrName(rawAssignee, false);
      if (!ag) {
        return c.json({ ok: true, tasks: [] });
      }
      assigneeIdFilter = ag.id;
    }

    if (wantAll) {
      const channelIds =
        principal.scope === "worker"
          ? store.listChannelsForAgent(principal.agent.id).map((ch) => ch.id)
          : undefined;
      const tasks = store.listAllTasks({
        channelIds,
        status: statusFilter,
        assigneeId: assigneeIdFilter,
      });
      return c.json({ ok: true, tasks });
    }

    const resolved = resolvePrincipalChannel(c, rawChannel, principal);
    if ("response" in resolved) return resolved.response;
    const ch = resolved.channel;

    const agentsById = new Map(store.listAgents(false).map((a) => [a.id, a.handle]));
    let tasks = store.listTasks(ch.id).map((t) => ({
      ...t,
      assigneeHandle: t.assigneeId ? (agentsById.get(t.assigneeId) ?? null) : null,
    }));
    if (statusFilter) {
      tasks = tasks.filter((t) => t.status === statusFilter);
    }
    if (assigneeIdFilter) {
      tasks = tasks.filter((t) => t.assigneeId === assigneeIdFilter);
    }

    return c.json({ ok: true, channel: ch, tasks });
  });

  app.get("/agent-api/tasks/:numOrId", (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const resolved = resolveTaskForPrincipal(
      c,
      c.req.param("numOrId"),
      c.req.query("channel"),
      principal,
    );
    if ("response" in resolved) return resolved.response;

    const { task } = resolved;
    return c.json({
      ok: true,
      task,
      logs: store.listTaskLogs(task.id),
    });
  });

  app.post("/agent-api/tasks", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const body = await readJson<{
      channel?: string;
      title?: string;
      status?: TaskStatus;
      assignToSelf?: boolean;
      assigneeHandle?: string | null;
      assignee?: string | null;
    }>(c);
    if (!body || typeof body.title !== "string" || !body.title.trim()) {
      return jsonError(
        c,
        400,
        "任务标题不能为空 (Task title is required)",
        '请提供 --title，例如: raftlite task create --channel "#频道" --title "补齐单元测试"',
      );
    }
    if (body.status !== undefined && !isValidTaskStatus(body.status)) {
      return jsonError(
        c,
        400,
        `无效的任务状态 "${String(body.status)}"`,
        "合法状态仅限: todo | doing | done。",
      );
    }

    const resolved = resolvePrincipalChannel(c, body.channel, principal);
    if ("response" in resolved) return resolved.response;
    const ch = resolved.channel;

    const rawAssignee = (body.assigneeHandle ?? body.assignee ?? "").trim();
    let assignee: AgentRecord | null = null;
    let assigneeId: string | null = null;

    if (rawAssignee) {
      assignee = resolveAgentByHandleOrName(rawAssignee, false);
      if (!assignee) {
        const handles = store
          .listAgents(false)
          .map((a) => `@${a.handle}`)
          .join(", ");
        return jsonError(
          c,
          404,
          `未找到指派的 Agent "${rawAssignee}" (Assignee agent not found: ${rawAssignee})`,
          handles ? `当前已有 Agent: ${handles}。` : "当前尚未创建任何 Agent。",
        );
      }
      assigneeId = assignee.id;
    } else if (
      principal.scope !== "owner" &&
      body.assignToSelf !== false &&
      store.isAgentInChannel(ch.id, principal.agent.id)
    ) {
      assignee = principal.agent;
      assigneeId = principal.agent.id;
    }

    const status: TaskStatus =
      body.status ??
      (principal.scope !== "owner" && assigneeId === principal.agent.id ? "doing" : "todo");

    const task = store.createTask({
      channelId: ch.id,
      title: body.title,
      status,
      assigneeId,
    });

    if (principal.scope === "owner") {
      const message = store.insertMessage({
        channelId: ch.id,
        senderKind: "human",
        senderId: "me",
        content: assignee
          ? `已创建任务 #${task.number}：${task.title} @${assignee.handle}`
          : `已创建任务 #${task.number}：${task.title}`,
        taskId: task.id,
        hops: 0,
      });
      eventBus.emit({ type: "task:upserted", task });
      eventBus.emit({ type: "message:created", message });

      if (assigneeId) {
        coordinator.enqueueWake({
          agentId: assigneeId,
          channelId: ch.id,
          triggerSeq: message.seq,
          triggerHops: 0,
        });
      }

      return c.json({ ok: true, task });
    }

    const { agent, ctx } = principal;
    const wasMember = store.isAgentInChannel(ch.id, agent.id);
    const prevAgentIds = [...ch.agentIds];

    if (wasMember) {
      store.advanceAgentReadCursor(ch.id, agent.id, store.getLatestChannelSeq(ch.id));
    }

    const nextHops =
      principal.scope === "assistant" && ch.id !== ctx.defaultChannelId
        ? 1
        : ctx.triggerHops + 1;

    const message = store.insertMessage({
      channelId: ch.id,
      senderKind: "agent",
      senderId: agent.id,
      content:
        assignee && assignee.id !== agent.id
          ? `已创建任务 #${task.number}：${task.title} @${assignee.handle}`
          : `已创建任务 #${task.number}：${task.title}`,
      taskId: task.id,
      hops: nextHops,
    });
    if (!wasMember) {
      store.setChannelAgents(ch.id, prevAgentIds);
    }

    eventBus.emit({ type: "task:upserted", task });
    eventBus.emit({ type: "message:created", message });
    const refreshedCh = store.getChannel(ch.id);
    if (refreshedCh) {
      eventBus.emit({ type: "channel:upserted", channel: refreshedCh });
    }

    if (assigneeId && assigneeId !== agent.id && nextHops < MAX_AGENT_HOPS) {
      coordinator.enqueueWake({
        agentId: assigneeId,
        channelId: ch.id,
        triggerSeq: message.seq,
        triggerHops: nextHops,
      });
    }

    return c.json({ ok: true, task });
  });

  app.patch("/agent-api/tasks/:numOrId", async (c) => {
    const principal = authenticatePrincipal(c);
    if (!principal) return unauthorizedResponse(c);

    const body = await readJson<{
      channel?: string;
      status?: TaskStatus;
      title?: string;
      claim?: boolean;
      assigneeHandle?: string | null;
      assignee?: string | null;
    }>(c);
    if (!body) {
      return jsonError(c, 400, "无效的 JSON 请求体", "请传入合法的 JSON 参数对象。");
    }
    if (body.status !== undefined && !isValidTaskStatus(body.status)) {
      return jsonError(
        c,
        400,
        `无效的任务状态 "${String(body.status)}"`,
        "合法状态仅限: todo | doing | done。",
      );
    }

    const resolved = resolveTaskForPrincipal(
      c,
      c.req.param("numOrId"),
      body.channel ?? c.req.query("channel"),
      principal,
    );
    if ("response" in resolved) return resolved.response;
    const existing = resolved.task;

    const rawAssign = body.assigneeHandle !== undefined ? body.assigneeHandle : body.assignee;
    let nextAssigneeId: string | null = existing.assigneeId;
    if (rawAssign === null || rawAssign === "") {
      nextAssigneeId = null;
    } else if (typeof rawAssign === "string" && rawAssign.trim()) {
      const target = resolveAgentByHandleOrName(rawAssign, false);
      if (!target) {
        const handles = store
          .listAgents(false)
          .map((a) => `@${a.handle}`)
          .join(", ");
        return jsonError(
          c,
          404,
          `未找到指派的 Agent "${rawAssign}"`,
          handles ? `当前已有 Agent: ${handles}。` : "当前尚未创建任何 Agent。",
        );
      }
      nextAssigneeId = target.id;
    } else if (
      principal.scope !== "owner" &&
      (body.claim || body.status === "doing") &&
      !existing.assigneeId &&
      store.isAgentInChannel(existing.channelId, principal.agent.id)
    ) {
      nextAssigneeId = principal.agent.id;
    }

    const nextStatus: TaskStatus = body.status ?? (body.claim ? "doing" : existing.status);

    const updated = store.updateTask(existing.id, {
      title: body.title,
      status: nextStatus,
      assigneeId: nextAssigneeId,
    })!;

    const actorId = principal.scope === "owner" ? "me" : principal.agent.id;
    const log = store.appendTaskLog({
      taskId: updated.id,
      agentId: actorId,
      stepKind: "note",
      detail: `status -> ${updated.status}`,
    });

    eventBus.emit({ type: "task:upserted", task: updated });
    eventBus.emit({ type: "task:log", log });
    const refreshedCh = store.getChannel(updated.channelId);
    if (refreshedCh) {
      eventBus.emit({ type: "channel:upserted", channel: refreshedCh });
    }

    const actorAgentId = principal.scope === "owner" ? null : principal.agent.id;
    const triggerHops = principal.scope === "owner" ? 0 : principal.ctx.triggerHops + 1;
    if (
      updated.assigneeId &&
      updated.assigneeId !== existing.assigneeId &&
      updated.assigneeId !== actorAgentId &&
      updated.status !== "done" &&
      triggerHops < MAX_AGENT_HOPS
    ) {
      coordinator.enqueueWake({
        agentId: updated.assigneeId,
        channelId: updated.channelId,
        triggerSeq: store.getLatestChannelSeq(updated.channelId),
        triggerHops,
      });
    }

    return c.json({ ok: true, task: updated });
  });

  // ==========================================================================
  // Static Web UI Serving (SPA fallback)
  // ==========================================================================

  if (staticDir && existsSync(staticDir)) {
    const rootDir = resolve(staticDir);

    app.get("*", (c) => {
      const reqPath = c.req.path;
      if (
        reqPath === "/api" ||
        reqPath.startsWith("/api/") ||
        reqPath === "/agent-api" ||
        reqPath.startsWith("/agent-api/")
      ) {
        return c.notFound();
      }

      let decodedPath = reqPath;
      try {
        decodedPath = decodeURIComponent(reqPath);
      } catch {
        return c.text("Bad Request", 400);
      }

      const relPath = decodedPath.replace(/^\/+/, "");
      if (relPath) {
        const candidate = resolve(rootDir, relPath);
        if (candidate !== rootDir && !candidate.startsWith(rootDir + sep)) {
          return c.text("Forbidden", 403);
        }
        if (existsSync(candidate) && statSync(candidate).isFile()) {
          const ext = extname(candidate).toLowerCase();
          const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
          const content = readFileSync(candidate);
          return c.body(content, 200, { "Content-Type": contentType });
        }
      }

      const indexFile = join(rootDir, "index.html");
      if (existsSync(indexFile) && statSync(indexFile).isFile()) {
        const html = readFileSync(indexFile);
        const headers: Record<string, string> = {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-cache",
        };
        if (uiSessionSecret) {
          headers["Set-Cookie"] = `raftlite_ui=${uiSessionSecret}; HttpOnly; SameSite=Strict; Path=/`;
        }
        return c.body(html, 200, headers);
      }

      return c.notFound();
    });
  }

  return app;
}
