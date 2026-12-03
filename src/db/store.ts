import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ensureAgentFiles,
  expandPath,
  normalizeChannelName,
  normalizeHandle,
  readAgentMemory,
  readAgentRole,
  writeAgentRole,
} from "../core/workspace.ts";
import type {
  AgentRecord,
  AgentStatus,
  ChannelRecord,
  MessageRecord,
  SenderKind,
  StepKind,
  TaskLogRecord,
  TaskRecord,
  TaskStatus,
} from "../shared/types.ts";

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS agents (
  id             TEXT PRIMARY KEY,
  handle         TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  engine         TEXT NOT NULL,
  model          TEXT,
  workdir        TEXT NOT NULL,
  session_id     TEXT,
  status         TEXT NOT NULL DEFAULT 'idle',
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL UNIQUE,
  workdir        TEXT,
  task_seq       INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_agents (
  channel_id     TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  agent_id       TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  last_read_seq  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (channel_id, agent_id)
);

CREATE TABLE IF NOT EXISTS tasks (
  id             TEXT PRIMARY KEY,
  channel_id     TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  number         INTEGER NOT NULL,
  title          TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'done')),
  assignee_id    TEXT REFERENCES agents(id) ON DELETE SET NULL,
  source_seq     INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE (channel_id, number)
);

CREATE TABLE IF NOT EXISTS messages (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id     TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  sender_kind    TEXT NOT NULL CHECK (sender_kind IN ('human', 'agent', 'system')),
  sender_id      TEXT NOT NULL,
  content        TEXT NOT NULL,
  task_id        TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  hops           INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_messages_channel_seq ON messages(channel_id, seq);

CREATE TABLE IF NOT EXISTS task_logs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id        TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id       TEXT NOT NULL,
  step_kind      TEXT NOT NULL,
  detail         TEXT NOT NULL,
  created_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_task_logs_task ON task_logs(task_id, id);
`;

export class RaftLiteStore {
  readonly db: DatabaseSync;
  readonly homeDir: string;

  constructor(homeDir: string, dbFilePath?: string) {
    this.homeDir = homeDir;
    const dbPath = dbFilePath ?? join(homeDir, "raftlite.db");
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SCHEMA_SQL);
  }

  close(): void {
    this.db.close();
  }

  // ==========================================================================
  // Agents
  // ==========================================================================

  listAgents(includeFiles = true): AgentRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM agents ORDER BY created_at ASC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.hydrateAgent(r, includeFiles));
  }

  getAgent(idOrHandle: string, includeFiles = true): AgentRecord | null {
    const clean = idOrHandle.replace(/^@+/, "");
    const row = this.db
      .prepare("SELECT * FROM agents WHERE id = ? OR handle = ? LIMIT 1")
      .get(clean, clean.toLowerCase()) as Record<string, unknown> | undefined;
    return row ? this.hydrateAgent(row, includeFiles) : null;
  }

  createAgent(input: {
    name: string;
    handle?: string;
    engine: string;
    model?: string | null;
    workdir: string;
    rolePrompt?: string;
  }): AgentRecord {
    const id = `ag_${randomUUID().slice(0, 8)}`;
    const baseHandle = normalizeHandle(input.handle || input.name);
    let handle = baseHandle;
    let suffix = 2;
    while (this.getAgent(handle, false)) {
      handle = `${baseHandle}-${suffix++}`;
    }
    const now = Date.now();
    const workdir = expandPath(input.workdir || process.cwd());
    this.db
      .prepare(
        `INSERT INTO agents (id, handle, name, engine, model, workdir, session_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, 'idle', ?)`,
      )
      .run(id, handle, input.name.trim(), input.engine.trim(), input.model || null, workdir, now);

    ensureAgentFiles(this.homeDir, handle, input.name.trim(), input.rolePrompt);
    return this.getAgent(id, true)!;
  }

  updateAgent(
    id: string,
    patch: {
      name?: string;
      handle?: string;
      engine?: string;
      model?: string | null;
      workdir?: string;
      rolePrompt?: string;
    },
  ): AgentRecord | null {
    const existing = this.getAgent(id, true);
    if (!existing) return null;

    const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
    const nextEngine = patch.engine !== undefined ? patch.engine.trim() : existing.engine;
    const nextModel = patch.model !== undefined ? patch.model || null : existing.model;
    const nextWorkdir = patch.workdir !== undefined ? expandPath(patch.workdir) : existing.workdir;
    // Reset session if engine changed so the new engine starts cleanly
    const nextSessionId = nextEngine !== existing.engine ? null : existing.sessionId;

    this.db
      .prepare(
        `UPDATE agents
         SET name = ?, engine = ?, model = ?, workdir = ?, session_id = ?
         WHERE id = ?`,
      )
      .run(nextName, nextEngine, nextModel, nextWorkdir, nextSessionId, existing.id);

    if (patch.rolePrompt !== undefined) {
      writeAgentRole(this.homeDir, existing.handle, patch.rolePrompt);
    }
    return this.getAgent(existing.id, true);
  }

  updateAgentSession(agentId: string, sessionId: string | null): void {
    this.db.prepare("UPDATE agents SET session_id = ? WHERE id = ?").run(sessionId, agentId);
  }

  updateAgentStatus(agentId: string, status: AgentStatus): void {
    this.db.prepare("UPDATE agents SET status = ? WHERE id = ?").run(status, agentId);
  }

  deleteAgent(id: string): boolean {
    const res = this.db.prepare("DELETE FROM agents WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  private hydrateAgent(row: Record<string, unknown>, includeFiles: boolean): AgentRecord {
    const handle = String(row.handle);
    return {
      id: String(row.id),
      handle,
      name: String(row.name),
      engine: String(row.engine),
      model: row.model ? String(row.model) : null,
      workdir: String(row.workdir),
      sessionId: row.session_id ? String(row.session_id) : null,
      status: (row.status as AgentStatus) || "idle",
      rolePrompt: includeFiles ? readAgentRole(this.homeDir, handle) : undefined,
      memoryPreview: includeFiles ? readAgentMemory(this.homeDir, handle, 4096) : undefined,
      createdAt: Number(row.created_at),
    };
  }

  // ==========================================================================
  // Channels
  // ==========================================================================

  listChannels(): ChannelRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM channels ORDER BY created_at ASC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.hydrateChannel(r));
  }

  getChannel(idOrName: string): ChannelRecord | null {
    const clean = idOrName.trim().replace(/^#+/, "");
    const row = this.db
      .prepare("SELECT * FROM channels WHERE id = ? OR name = ? LIMIT 1")
      .get(clean, clean.toLowerCase()) as Record<string, unknown> | undefined;
    return row ? this.hydrateChannel(row) : null;
  }

  createChannel(input: { name: string; workdir?: string | null; agentIds?: string[] }): ChannelRecord {
    const id = `ch_${randomUUID().slice(0, 8)}`;
    const baseName = normalizeChannelName(input.name);
    let name = baseName;
    let suffix = 2;
    while (this.getChannel(name)) {
      name = `${baseName}-${suffix++}`;
    }
    const workdir = input.workdir ? expandPath(input.workdir) : null;
    const now = Date.now();
    this.db
      .prepare("INSERT INTO channels (id, name, workdir, task_seq, created_at) VALUES (?, ?, ?, 0, ?)")
      .run(id, name, workdir, now);

    if (input.agentIds?.length) {
      this.setChannelAgents(id, input.agentIds);
    }
    return this.getChannel(id)!;
  }

  updateChannel(
    id: string,
    patch: { name?: string; workdir?: string | null; agentIds?: string[] },
  ): ChannelRecord | null {
    const existing = this.getChannel(id);
    if (!existing) return null;
    const nextName = patch.name !== undefined ? normalizeChannelName(patch.name) : existing.name;
    const nextWorkdir =
      patch.workdir !== undefined ? (patch.workdir ? expandPath(patch.workdir) : null) : existing.workdir;

    this.db
      .prepare("UPDATE channels SET name = ?, workdir = ? WHERE id = ?")
      .run(nextName, nextWorkdir, existing.id);

    if (patch.agentIds !== undefined) {
      this.setChannelAgents(existing.id, patch.agentIds);
    }
    return this.getChannel(existing.id);
  }

  setChannelAgents(channelId: string, agentIds: string[]): void {
    const currentSeq = this.getLatestChannelSeq(channelId);
    const existingRows = this.db
      .prepare("SELECT agent_id, last_read_seq FROM channel_agents WHERE channel_id = ?")
      .all(channelId) as { agent_id: string; last_read_seq: number }[];
    const cursorMap = new Map(existingRows.map((r) => [r.agent_id, r.last_read_seq]));

    this.db.prepare("DELETE FROM channel_agents WHERE channel_id = ?").run(channelId);
    const insert = this.db.prepare(
      "INSERT OR IGNORE INTO channel_agents (channel_id, agent_id, last_read_seq) VALUES (?, ?, ?)",
    );
    for (const agentId of agentIds) {
      insert.run(channelId, agentId, cursorMap.get(agentId) ?? currentSeq);
    }
  }

  listChannelAgents(channelId: string): AgentRecord[] {
    const rows = this.db
      .prepare(
        `SELECT a.* FROM agents a
         JOIN channel_agents ca ON ca.agent_id = a.id
         WHERE ca.channel_id = ?
         ORDER BY a.created_at ASC`,
      )
      .all(channelId) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateAgent(r, false));
  }

  deleteChannel(id: string): boolean {
    const res = this.db.prepare("DELETE FROM channels WHERE id = ?").run(id);
    return Number(res.changes) > 0;
  }

  private hydrateChannel(row: Record<string, unknown>): ChannelRecord {
    const id = String(row.id);
    const memberRows = this.db
      .prepare("SELECT agent_id FROM channel_agents WHERE channel_id = ? ORDER BY rowid ASC")
      .all(id) as { agent_id: string }[];
    return {
      id,
      name: String(row.name),
      workdir: row.workdir ? String(row.workdir) : null,
      taskSeq: Number(row.task_seq),
      agentIds: memberRows.map((m) => m.agent_id),
      createdAt: Number(row.created_at),
    };
  }

  // ==========================================================================
  // Messages & Read Cursors (including Held-Draft freshness check)
  // ==========================================================================

  getLatestChannelSeq(channelId: string): number {
    const row = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE channel_id = ?")
      .get(channelId) as { max_seq: number };
    return Number(row?.max_seq ?? 0);
  }

  getAgentReadCursor(channelId: string, agentId: string): number {
    const row = this.db
      .prepare("SELECT last_read_seq FROM channel_agents WHERE channel_id = ? AND agent_id = ?")
      .get(channelId, agentId) as { last_read_seq: number } | undefined;
    return Number(row?.last_read_seq ?? 0);
  }

  advanceAgentReadCursor(channelId: string, agentId: string, seq: number): void {
    this.db
      .prepare(
        `INSERT INTO channel_agents (channel_id, agent_id, last_read_seq)
         VALUES (?, ?, ?)
         ON CONFLICT(channel_id, agent_id) DO UPDATE SET
           last_read_seq = MAX(channel_agents.last_read_seq, excluded.last_read_seq)`,
      )
      .run(channelId, agentId, seq);
  }

  /**
   * Returns messages from others in `channelId` strictly newer than the agent's `last_read_seq`.
   * Powers the Held-Draft freshness gate so agents don't speak over unread messages.
   */
  getUnseenMessagesForAgent(channelId: string, agentId: string): MessageRecord[] {
    const cursor = this.getAgentReadCursor(channelId, agentId);
    const rows = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE channel_id = ? AND seq > ? AND NOT (sender_kind = 'agent' AND sender_id = ?)
         ORDER BY seq ASC`,
      )
      .all(channelId, cursor, agentId) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateMessage(r));
  }

  insertMessage(input: {
    channelId: string;
    senderKind: SenderKind;
    senderId: string;
    content: string;
    taskId?: string | null;
    hops?: number;
  }): MessageRecord {
    const now = Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO messages (channel_id, sender_kind, sender_id, content, task_id, hops, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.channelId,
        input.senderKind,
        input.senderId,
        input.content,
        input.taskId ?? null,
        input.hops ?? 0,
        now,
      );
    const seq = Number(res.lastInsertRowid);
    if (input.senderKind === "agent") {
      this.advanceAgentReadCursor(input.channelId, input.senderId, seq);
    }
    return this.getMessageBySeq(seq)!;
  }

  linkMessageTask(seq: number, taskId: string): MessageRecord | null {
    this.db.prepare("UPDATE messages SET task_id = ? WHERE seq = ?").run(taskId, seq);
    return this.getMessageBySeq(seq);
  }

  getMessageBySeq(seq: number): MessageRecord | null {
    const row = this.db
      .prepare("SELECT * FROM messages WHERE seq = ?")
      .get(seq) as Record<string, unknown> | undefined;
    return row ? this.hydrateMessage(row) : null;
  }

  listMessages(channelId: string, limit = 100): MessageRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM messages WHERE channel_id = ? ORDER BY seq DESC LIMIT ?
         ) ORDER BY seq ASC`,
      )
      .all(channelId, limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateMessage(r));
  }

  private hydrateMessage(row: Record<string, unknown>): MessageRecord {
    const senderKind = row.sender_kind as SenderKind;
    const senderId = String(row.sender_id);
    let senderName = senderKind === "human" ? "我" : "系统";
    let senderEngine: string | null = null;
    if (senderKind === "agent") {
      const ag = this.getAgent(senderId, false);
      if (ag) {
        senderName = ag.name;
        senderEngine = ag.engine;
      } else {
        senderName = senderId;
      }
    }
    const taskId = row.task_id ? String(row.task_id) : null;
    return {
      seq: Number(row.seq),
      channelId: String(row.channel_id),
      senderKind,
      senderId,
      senderName,
      senderEngine,
      content: String(row.content),
      taskId,
      task: taskId ? this.getTaskById(taskId) : null,
      hops: Number(row.hops ?? 0),
      createdAt: Number(row.created_at),
    };
  }

  // ==========================================================================
  // Tasks & Task Execution Logs
  // ==========================================================================

  createTask(input: {
    channelId: string;
    title: string;
    status?: TaskStatus;
    assigneeId?: string | null;
    sourceSeq?: number | null;
  }): TaskRecord {
    const id = `tsk_${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("UPDATE channels SET task_seq = task_seq + 1 WHERE id = ?").run(input.channelId);
      const seqRow = this.db
        .prepare("SELECT task_seq FROM channels WHERE id = ?")
        .get(input.channelId) as { task_seq: number };
      const number = Number(seqRow.task_seq);

      this.db
        .prepare(
          `INSERT INTO tasks (id, channel_id, number, title, status, assignee_id, source_seq, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.channelId,
          number,
          input.title.trim(),
          input.status ?? "todo",
          input.assigneeId ?? null,
          input.sourceSeq ?? null,
          now,
          now,
        );
      if (input.sourceSeq) {
        this.db.prepare("UPDATE messages SET task_id = ? WHERE seq = ?").run(id, input.sourceSeq);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    return this.getTaskById(id)!;
  }

  getTaskById(id: string): TaskRecord | null {
    const row = this.db
      .prepare("SELECT * FROM tasks WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.hydrateTask(row) : null;
  }

  getTaskByChannelAndNumber(channelId: string, numOrId: string | number): TaskRecord | null {
    const raw = String(numOrId).trim().replace(/^#+/, "");
    const asNum = Number(raw);
    if (Number.isInteger(asNum) && asNum > 0) {
      const row = this.db
        .prepare("SELECT * FROM tasks WHERE channel_id = ? AND number = ?")
        .get(channelId, asNum) as Record<string, unknown> | undefined;
      if (row) return this.hydrateTask(row);
    }
    return this.getTaskById(raw);
  }

  listTasks(channelId: string): TaskRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM tasks WHERE channel_id = ? ORDER BY number DESC")
      .all(channelId) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateTask(r));
  }

  findActiveTaskForAgent(channelId: string, agentId: string): TaskRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM tasks
         WHERE channel_id = ? AND assignee_id = ? AND status = 'doing'
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(channelId, agentId) as Record<string, unknown> | undefined;
    return row ? this.hydrateTask(row) : null;
  }

  updateTask(
    id: string,
    patch: { title?: string; status?: TaskStatus; assigneeId?: string | null },
  ): TaskRecord | null {
    const existing = this.getTaskById(id);
    if (!existing) return null;
    const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
    const nextStatus = patch.status !== undefined ? patch.status : existing.status;
    const nextAssignee = patch.assigneeId !== undefined ? patch.assigneeId : existing.assigneeId;
    const now = Date.now();
    this.db
      .prepare("UPDATE tasks SET title = ?, status = ?, assignee_id = ?, updated_at = ? WHERE id = ?")
      .run(nextTitle, nextStatus, nextAssignee, now, id);
    return this.getTaskById(id);
  }

  appendTaskLog(input: {
    taskId: string;
    agentId: string;
    stepKind: StepKind;
    detail: string;
  }): TaskLogRecord {
    const now = Date.now();
    const res = this.db
      .prepare(
        "INSERT INTO task_logs (task_id, agent_id, step_kind, detail, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(input.taskId, input.agentId, input.stepKind, input.detail, now);
    const id = Number(res.lastInsertRowid);
    return {
      id,
      taskId: input.taskId,
      agentId: input.agentId,
      stepKind: input.stepKind,
      detail: input.detail,
      createdAt: now,
    };
  }

  listTaskLogs(taskId: string, limit = 100): TaskLogRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM task_logs WHERE task_id = ? ORDER BY id ASC LIMIT ?")
      .all(taskId, limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id),
      taskId: String(r.task_id),
      agentId: String(r.agent_id),
      stepKind: r.step_kind as StepKind,
      detail: String(r.detail),
      createdAt: Number(r.created_at),
    }));
  }

  private hydrateTask(row: Record<string, unknown>): TaskRecord {
    return {
      id: String(row.id),
      channelId: String(row.channel_id),
      number: Number(row.number),
      title: String(row.title),
      status: row.status as TaskStatus,
      assigneeId: row.assignee_id ? String(row.assignee_id) : null,
      sourceSeq: row.source_seq ? Number(row.source_seq) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }
}
