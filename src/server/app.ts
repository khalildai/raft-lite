import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import type { RealtimeEventBus } from "../core/eventBus.ts";
import { computeWakeTargets } from "../core/router.ts";
import type { RaftLiteStore } from "../db/store.ts";
import {
  MAX_AGENT_HOPS,
  type ActiveAgentTokenContext,
  type AgentCoordinator,
  type AgentRecord,
  type BootstrapResponse,
  type ChannelRecord,
  type EngineHost,
  type MessageRecord,
  type TaskRecord,
  type TaskStatus,
} from "../shared/types.ts";

export interface AppDeps {
  store: RaftLiteStore;
  engineHost: EngineHost;
  coordinator: AgentCoordinator;
  eventBus: RealtimeEventBus;
  staticDir?: string;
}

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

export function createApp(deps: AppDeps): Hono {
  const { store, engineHost, coordinator, eventBus, staticDir } = deps;
  const app = new Hono();

  app.use("/api/*", cors());
  app.use("/agent-api/*", cors());

  function enrichAgent(agent: AgentRecord): AgentRecord {
    const live = coordinator.getAgentLiveState(agent.id);
    return {
      ...agent,
      status: live.status,
      activityDetail: live.activityDetail,
      lastError: live.lastError,
    };
  }

  function resolveAgentByHandleOrName(raw: string): AgentRecord | null {
    const clean = raw.trim().replace(/^@+/, "");
    if (!clean) return null;
    const direct = store.getAgent(clean, false);
    if (direct) return direct;
    const lower = clean.toLowerCase();
    return store.listAgents(false).find((a) => a.name.trim().toLowerCase() === lower) ?? null;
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

  app.get("/api/bootstrap", async (c) => {
    const channels = store.listChannels();
    const agents = store.listAgents(true).map(enrichAgent);
    const engines = await engineHost.listEngines(false);
    return c.json({ channels, agents, engines } satisfies BootstrapResponse);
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
    }>(c);
    if (!body || typeof body.name !== "string" || !body.name.trim()) {
      return c.json({ error: "Agent name is required" }, 400);
    }
    if (typeof body.engine !== "string" || !body.engine.trim()) {
      return c.json({ error: "Agent engine is required" }, 400);
    }

    const created = store.createAgent({
      name: body.name,
      handle: body.handle,
      engine: body.engine,
      model: body.model ?? null,
      workdir: body.workdir || process.cwd(),
      rolePrompt: body.rolePrompt,
    });
    const agent = enrichAgent(created);
    eventBus.emit({ type: "agent:upserted", agent });
    return c.json({ ...agent, agent }, 201);
  });

  app.patch("/api/agents/:id", async (c) => {
    const existing = store.getAgent(c.req.param("id"), true);
    if (!existing) {
      return c.json({ error: "Agent not found" }, 404);
    }

    const body = await readJson<{
      name?: string;
      handle?: string;
      engine?: string;
      model?: string | null;
      workdir?: string;
      rolePrompt?: string;
    }>(c);
    if (!body) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    if (body.engine !== undefined && body.engine.trim() !== existing.engine) {
      await coordinator.resetAgentSession(existing.id);
    }

    const updated = store.updateAgent(existing.id, body);
    if (!updated) {
      return c.json({ error: "Agent not found" }, 404);
    }
    const agent = enrichAgent(updated);
    eventBus.emit({ type: "agent:upserted", agent });
    return c.json({ ...agent, agent });
  });

  app.post("/api/agents/:id/reset-session", async (c) => {
    const existing = store.getAgent(c.req.param("id"), true);
    if (!existing) {
      return c.json({ error: "Agent not found" }, 404);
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
      return c.json({ error: "Agent not found" }, 404);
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
      return c.json({ error: "Channel name is required" }, 400);
    }

    const channel = store.createChannel({
      name: body.name,
      workdir: body.workdir ?? null,
      agentIds: Array.isArray(body.agentIds) ? body.agentIds : undefined,
    });
    eventBus.emit({ type: "channel:upserted", channel });
    return c.json({ ...channel, channel }, 201);
  });

  app.patch("/api/channels/:id", async (c) => {
    const existing = store.getChannel(c.req.param("id"));
    if (!existing) {
      return c.json({ error: "Channel not found" }, 404);
    }

    const body = await readJson<{
      name?: string;
      workdir?: string | null;
      agentIds?: string[];
    }>(c);
    if (!body) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const channel = store.updateChannel(existing.id, body)!;
    eventBus.emit({ type: "channel:upserted", channel });
    return c.json({ ...channel, channel });
  });

  app.delete("/api/channels/:id", (c) => {
    const existing = store.getChannel(c.req.param("id"));
    if (!existing) {
      return c.json({ error: "Channel not found" }, 404);
    }

    store.deleteChannel(existing.id);
    eventBus.emit({ type: "channel:deleted", channelId: existing.id });
    return c.json({ ok: true, channelId: existing.id });
  });

  app.get("/api/channels/:id/messages", (c) => {
    const ch = store.getChannel(c.req.param("id"));
    if (!ch) {
      return c.json({ error: "Channel not found" }, 404);
    }
    const rawLimit = Number(c.req.query("limit") ?? 100);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 1000) : 100;
    return c.json({ messages: store.listMessages(ch.id, limit) });
  });

  app.post("/api/channels/:id/messages", async (c) => {
    const ch = store.getChannel(c.req.param("id"));
    if (!ch) {
      return c.json({ error: "Channel not found" }, 404);
    }

    const body = await readJson<{ content?: string; taskId?: string | null }>(c);
    if (!body || typeof body.content !== "string" || !body.content.trim()) {
      return c.json({ error: "Message content is required" }, 400);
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
      return c.json({ error: "Channel not found" }, 404);
    }
    return c.json({ tasks: store.listTasks(ch.id) });
  });

  app.post("/api/channels/:id/tasks", async (c) => {
    const ch = store.getChannel(c.req.param("id"));
    if (!ch) {
      return c.json({ error: "Channel not found" }, 404);
    }

    const body = await readJson<{
      title?: string;
      assigneeId?: string | null;
      sourceSeq?: number | null;
      status?: TaskStatus;
      postToChat?: boolean;
    }>(c);
    if (!body || typeof body.title !== "string" || !body.title.trim()) {
      return c.json({ error: "Task title is required" }, 400);
    }
    if (body.status !== undefined && !isValidTaskStatus(body.status)) {
      return c.json({ error: "Invalid task status" }, 400);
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
      return c.json({ error: "Task not found" }, 404);
    }

    const body = await readJson<{
      title?: string;
      status?: TaskStatus;
      assigneeId?: string | null;
    }>(c);
    if (!body) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    if (body.status !== undefined && !isValidTaskStatus(body.status)) {
      return c.json({ error: "Invalid task status" }, 400);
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
      return c.json({ error: "Task not found" }, 404);
    }
    return c.json({ logs: store.listTaskLogs(existing.id) });
  });

  app.get("/api/events", (c) => {
    return streamSSE(c, async (stream) => {
      let closed = false;
      const unsubscribe = eventBus.subscribe((event) => {
        if (closed) return;
        void stream.writeSSE({ data: JSON.stringify(event) }).catch(() => {});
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
  // Agent CLI API (/agent-api/*)
  // ==========================================================================

  function authenticateAgent(c: Context): { ctx: ActiveAgentTokenContext; agent: AgentRecord } | null {
    const authHeader = c.req.header("Authorization") ?? "";
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) return null;
    const token = match[1]!.trim();
    if (!token) return null;
    const ctx = coordinator.resolveAgentToken(token);
    if (!ctx) return null;
    const agent = store.getAgent(ctx.agentId, false);
    if (!agent) return null;
    return { ctx, agent };
  }

  function resolveAgentChannel(
    rawChannel: string | undefined | null,
    ctx: ActiveAgentTokenContext,
  ): { channel: ChannelRecord } | { error: string; status: 400 | 404 } {
    const target = rawChannel?.trim() || ctx.defaultChannelId;
    if (!target) {
      return { error: "Channel is required (pass --channel <#name>)", status: 400 };
    }
    const ch = store.getChannel(target);
    if (!ch) {
      return { error: `Channel not found: ${target}`, status: 404 };
    }
    return { channel: ch };
  }

  app.get("/agent-api/read", (c) => {
    const auth = authenticateAgent(c);
    if (!auth) return c.json({ error: "unauthorized" }, 401);
    const { ctx, agent } = auth;

    const resolved = resolveAgentChannel(c.req.query("channel"), ctx);
    if ("error" in resolved) {
      return c.json({ error: resolved.error }, resolved.status);
    }
    const ch = resolved.channel;

    const rawLimit = Number(c.req.query("limit") ?? 20);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 500) : 20;
    const rawMessages = store.listMessages(ch.id, limit);
    const latestSeq =
      rawMessages.length > 0
        ? rawMessages[rawMessages.length - 1]!.seq
        : store.getLatestChannelSeq(ch.id);
    store.advanceAgentReadCursor(ch.id, agent.id, latestSeq);

    return c.json({
      channel: ch,
      messages: rawMessages.map(withSenderHandle),
    });
  });

  app.post("/agent-api/send", async (c) => {
    const auth = authenticateAgent(c);
    if (!auth) return c.json({ error: "unauthorized" }, 401);
    const { ctx, agent } = auth;

    const body = await readJson<{
      channel?: string;
      content?: string;
      taskNumberOrId?: string | number;
      force?: boolean;
    }>(c);
    if (!body || typeof body.content !== "string" || !body.content.trim()) {
      return c.json({ error: "Message content is required" }, 400);
    }

    const resolved = resolveAgentChannel(body.channel, ctx);
    if ("error" in resolved) {
      return c.json({ error: resolved.error }, resolved.status);
    }
    const ch = resolved.channel;

    // Held-Draft Freshness Gate
    if (!body.force) {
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

    let linkedTask: TaskRecord | null = null;
    if (
      body.taskNumberOrId !== undefined &&
      body.taskNumberOrId !== null &&
      String(body.taskNumberOrId).trim() !== ""
    ) {
      linkedTask = store.getTaskByChannelAndNumber(ch.id, body.taskNumberOrId);
    }

    const message = store.insertMessage({
      channelId: ch.id,
      senderKind: "agent",
      senderId: agent.id,
      content: body.content,
      taskId: linkedTask?.id ?? null,
      hops: ctx.triggerHops + 1,
    });
    eventBus.emit({ type: "message:created", message });

    const wakes = computeWakeTargets({ store, channelId: ch.id, message });
    for (const wake of wakes) {
      coordinator.enqueueWake(wake);
    }

    return c.json({ ok: true, message: withSenderHandle(message) });
  });

  app.get("/agent-api/tasks", (c) => {
    const auth = authenticateAgent(c);
    if (!auth) return c.json({ error: "unauthorized" }, 401);
    const { ctx } = auth;

    const resolved = resolveAgentChannel(c.req.query("channel"), ctx);
    if ("error" in resolved) {
      return c.json({ error: resolved.error }, resolved.status);
    }
    const ch = resolved.channel;

    const agentsById = new Map(store.listAgents(false).map((a) => [a.id, a.handle]));
    const tasks = store.listTasks(ch.id).map((t) => ({
      ...t,
      assigneeHandle: t.assigneeId ? (agentsById.get(t.assigneeId) ?? null) : null,
    }));

    return c.json({ ok: true, channel: ch, tasks });
  });

  app.post("/agent-api/tasks", async (c) => {
    const auth = authenticateAgent(c);
    if (!auth) return c.json({ error: "unauthorized" }, 401);
    const { ctx, agent } = auth;

    const body = await readJson<{
      channel?: string;
      title?: string;
      status?: TaskStatus;
      assignToSelf?: boolean;
      assigneeHandle?: string;
    }>(c);
    if (!body || typeof body.title !== "string" || !body.title.trim()) {
      return c.json({ error: "Task title is required" }, 400);
    }
    if (body.status !== undefined && !isValidTaskStatus(body.status)) {
      return c.json({ error: "Invalid task status" }, 400);
    }

    const resolved = resolveAgentChannel(body.channel, ctx);
    if ("error" in resolved) {
      return c.json({ error: resolved.error }, resolved.status);
    }
    const ch = resolved.channel;

    let assigneeId: string | null = null;
    if (body.assigneeHandle && body.assigneeHandle.trim()) {
      const target = resolveAgentByHandleOrName(body.assigneeHandle);
      if (!target) {
        return c.json({ error: `Assignee agent not found: ${body.assigneeHandle}` }, 404);
      }
      assigneeId = target.id;
    } else if (body.assignToSelf !== false) {
      assigneeId = agent.id;
    }

    const status: TaskStatus = body.status ?? (assigneeId === agent.id ? "doing" : "todo");
    const task = store.createTask({
      channelId: ch.id,
      title: body.title,
      status,
      assigneeId,
    });

    store.advanceAgentReadCursor(ch.id, agent.id, store.getLatestChannelSeq(ch.id));

    const nextHops = ctx.triggerHops + 1;
    const message = store.insertMessage({
      channelId: ch.id,
      senderKind: "agent",
      senderId: agent.id,
      content: `已创建任务 #${task.number}：${task.title}`,
      taskId: task.id,
      hops: nextHops,
    });

    eventBus.emit({ type: "task:upserted", task });
    eventBus.emit({ type: "message:created", message });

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
    const auth = authenticateAgent(c);
    if (!auth) return c.json({ error: "unauthorized" }, 401);
    const { ctx, agent } = auth;

    const body = await readJson<{
      channel?: string;
      status?: TaskStatus;
      title?: string;
      claim?: boolean;
    }>(c);
    if (!body) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    if (body.status !== undefined && !isValidTaskStatus(body.status)) {
      return c.json({ error: "Invalid task status" }, 400);
    }

    const numOrId = c.req.param("numOrId");
    const rawChannel = body.channel ?? c.req.query("channel") ?? ctx.defaultChannelId;

    let existing: TaskRecord | null = null;
    if (rawChannel) {
      const ch = store.getChannel(rawChannel);
      if (!ch) {
        return c.json({ error: `Channel not found: ${rawChannel}` }, 404);
      }
      existing = store.getTaskByChannelAndNumber(ch.id, numOrId);
    }
    if (!existing) {
      existing = store.getTaskById(numOrId.trim().replace(/^#+/, ""));
    }
    if (!existing && !rawChannel) {
      const allChannels = store.listChannels();
      if (allChannels.length === 1) {
        existing = store.getTaskByChannelAndNumber(allChannels[0]!.id, numOrId);
      }
    }

    if (!existing) {
      return c.json({ error: `Task not found: ${numOrId}` }, 404);
    }

    const nextAssigneeId =
      (body.claim || body.status === "doing") && !existing.assigneeId
        ? agent.id
        : existing.assigneeId;
    const nextStatus: TaskStatus = body.status ?? (body.claim ? "doing" : existing.status);

    const updated = store.updateTask(existing.id, {
      title: body.title,
      status: nextStatus,
      assigneeId: nextAssigneeId,
    })!;

    const log = store.appendTaskLog({
      taskId: updated.id,
      agentId: agent.id,
      stepKind: "note",
      detail: `status -> ${updated.status}`,
    });

    eventBus.emit({ type: "task:upserted", task: updated });
    eventBus.emit({ type: "task:log", log });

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
        return c.body(html, 200, { "Content-Type": "text/html; charset=utf-8" });
      }

      return c.notFound();
    });
  }

  return app;
}
