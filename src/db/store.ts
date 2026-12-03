import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  agentHomeDir,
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
  SearchHit,
  SenderKind,
  StepKind,
  TaskLogRecord,
  TaskRecord,
  TaskStatus,
} from "../shared/types.ts";

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS agents (
  id             TEXT PRIMARY KEY,
  handle         TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  is_assistant   INTEGER NOT NULL DEFAULT 0,
  engine         TEXT NOT NULL,
  model          TEXT,
  workdir        TEXT NOT NULL,
  session_id     TEXT,
  status         TEXT NOT NULL DEFAULT 'idle',
  last_error     TEXT,
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL UNIQUE,
  is_direct      INTEGER NOT NULL DEFAULT 0,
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

CREATE TABLE IF NOT EXISTS agent_cursors (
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

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  content,
  content='messages',
  content_rowid='seq',
  tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS trg_messages_fts_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, content) VALUES (new.seq, new.content);
END;

CREATE TRIGGER IF NOT EXISTS trg_messages_fts_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.seq, old.content);
END;

CREATE TRIGGER IF NOT EXISTS trg_messages_fts_au AFTER UPDATE OF content ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.seq, old.content);
  INSERT INTO messages_fts(rowid, content) VALUES (new.seq, new.content);
END;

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

function buildSnippet(text: string, query: string, maxLen = 120): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxLen) return oneLine;
  const idx = oneLine.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return oneLine.slice(0, maxLen) + "…";
  const start = Math.max(0, idx - Math.floor((maxLen - query.length) / 2));
  const slice = oneLine.slice(start, start + maxLen);
  return `${start > 0 ? "…" : ""}${slice}${start + maxLen < oneLine.length ? "…" : ""}`;
}

export class RaftLiteStore {
  readonly db: DatabaseSync;
  readonly homeDir: string;

  constructor(homeDir: string, dbFilePath?: string) {
    this.homeDir = homeDir;
    const dbPath = dbFilePath ?? join(homeDir, "raftlite.db");
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(dbPath);
    try {
      chmodSync(dbPath, 0o600);
    } catch {
      // Ignore on platforms without POSIX chmod
    }
    this.db.exec(SCHEMA_SQL);
    this.runMigrations();
    // Self-heal any zombie 'working' statuses left behind by an unclean process exit
    this.db.exec("UPDATE agents SET status = 'idle' WHERE status = 'working'");
  }

  private runMigrations(): void {
    const agentCols = new Set(
      (this.db.prepare("PRAGMA table_info(agents)").all() as { name: string }[]).map((c) => c.name),
    );
    if (!agentCols.has("is_assistant")) {
      this.db.exec("ALTER TABLE agents ADD COLUMN is_assistant INTEGER NOT NULL DEFAULT 0");
    }
    if (!agentCols.has("last_error")) {
      this.db.exec("ALTER TABLE agents ADD COLUMN last_error TEXT");
    }

    const channelCols = new Set(
      (this.db.prepare("PRAGMA table_info(channels)").all() as { name: string }[]).map((c) => c.name),
    );
    if (!channelCols.has("is_direct")) {
      this.db.exec("ALTER TABLE channels ADD COLUMN is_direct INTEGER NOT NULL DEFAULT 0");
    }

    // Backfill decoupled agent_cursors from legacy channel_agents.last_read_seq
    this.db.exec(
      `INSERT OR IGNORE INTO agent_cursors (channel_id, agent_id, last_read_seq)
       SELECT channel_id, agent_id, last_read_seq FROM channel_agents WHERE last_read_seq > 0`,
    );

    // Backfill FTS index if messages already existed prior to FTS creation
    const msgCount = (this.db.prepare("SELECT COUNT(*) AS c FROM messages").get() as { c: number }).c;
    if (msgCount > 0) {
      const ftsCount = (this.db.prepare("SELECT COUNT(*) AS c FROM messages_fts").get() as { c: number }).c;
      if (ftsCount === 0) {
        this.db.exec("INSERT INTO messages_fts(messages_fts) VALUES ('rebuild')");
      }
    }
  }

  close(): void {
    this.db.close();
  }

  // ==========================================================================
  // Agents & Primary Assistant
  // ==========================================================================

  listAgents(includeFiles = true): AgentRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM agents ORDER BY is_assistant DESC, created_at ASC")
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.hydrateAgent(r, includeFiles));
  }

  getAgent(idOrHandle: string, includeFiles = true): AgentRecord | null {
    const clean = idOrHandle.trim().replace(/^@+/, "");
    const row = this.db
      .prepare("SELECT * FROM agents WHERE id = ? OR handle = ? OR name = ? LIMIT 1")
      .get(clean, clean.toLowerCase(), clean) as Record<string, unknown> | undefined;
    return row ? this.hydrateAgent(row, includeFiles) : null;
  }

  getAssistantAgent(includeFiles = true): AgentRecord | null {
    const row = this.db
      .prepare("SELECT * FROM agents WHERE is_assistant = 1 ORDER BY created_at ASC LIMIT 1")
      .get() as Record<string, unknown> | undefined;
    return row ? this.hydrateAgent(row, includeFiles) : null;
  }

  /**
   * Creates or updates the workspace's single Primary Assistant agent and ensures
   * its dedicated `#assistant` home channel exists and includes the assistant.
   */
  setupAssistant(input: {
    name?: string;
    handle?: string;
    engine: string;
    model?: string | null;
    workdir?: string;
    rolePrompt?: string;
  }): { assistant: AgentRecord; channel: ChannelRecord } {
    const existing = this.getAssistantAgent(true);
    let assistant: AgentRecord;
    if (existing) {
      assistant = this.updateAgent(existing.id, {
        name: input.name ?? existing.name,
        engine: input.engine,
        model: input.model !== undefined ? input.model : existing.model,
        workdir: input.workdir ?? existing.workdir,
        ...(input.rolePrompt !== undefined ? { rolePrompt: input.rolePrompt } : {}),
      })!;
    } else {
      const handle = normalizeHandle(input.handle || "assistant");
      const defaultDir = input.workdir ? expandPath(input.workdir) : agentHomeDir(this.homeDir, handle);
      assistant = this.createAgent({
        name: input.name?.trim() || "助手",
        handle,
        isAssistant: true,
        engine: input.engine,
        model: input.model ?? null,
        workdir: defaultDir,
        rolePrompt: input.rolePrompt,
      });
    }
    const channel = this.ensureAssistantChannel(assistant.id);
    return { assistant, channel };
  }

  ensureAssistantChannel(assistantId: string): ChannelRecord {
    const existing = this.getChannel("assistant");
    if (existing) {
      if (!existing.isDirect) {
        this.db.prepare("UPDATE channels SET is_direct = 1 WHERE id = ?").run(existing.id);
      }
      if (!existing.agentIds.includes(assistantId)) {
        this.setChannelAgents(existing.id, [...existing.agentIds, assistantId]);
      }
      return this.getChannel(existing.id)!;
    }

    const id = `ch_${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    this.db
      .prepare("INSERT INTO channels (id, name, is_direct, workdir, task_seq, created_at) VALUES (?, 'assistant', 1, NULL, 0, ?)")
      .run(id, now);
    this.setChannelAgents(id, [assistantId]);
    return this.getChannel(id)!;
  }

  createAgent(input: {
    name: string;
    handle?: string;
    isAssistant?: boolean;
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
    const isAssistant = Boolean(input.isAssistant);
    if (isAssistant) {
      this.db.prepare("UPDATE agents SET is_assistant = 0 WHERE is_assistant = 1").run();
    }
    const now = Date.now();
    const workdir = expandPath(input.workdir || agentHomeDir(this.homeDir, handle));
    this.db
      .prepare(
        `INSERT INTO agents (id, handle, name, is_assistant, engine, model, workdir, session_id, status, last_error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'idle', NULL, ?)`,
      )
      .run(
        id,
        handle,
        input.name.trim(),
        isAssistant ? 1 : 0,
        input.engine.trim(),
        input.model || null,
        workdir,
        now,
      );

    ensureAgentFiles(this.homeDir, handle, input.name.trim(), input.rolePrompt, isAssistant);
    if (isAssistant) {
      this.ensureAssistantChannel(id);
    }
    return this.getAgent(id, true)!;
  }

  updateAgent(
    id: string,
    patch: {
      name?: string;
      handle?: string;
      isAssistant?: boolean;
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
    const nextIsAssistant = patch.isAssistant !== undefined ? patch.isAssistant : Boolean(existing.isAssistant);
    const nextSessionId = nextEngine !== existing.engine ? null : existing.sessionId;
    const nextError = nextEngine !== existing.engine ? null : (existing.lastError ?? null);

    if (nextIsAssistant && !existing.isAssistant) {
      this.db.prepare("UPDATE agents SET is_assistant = 0 WHERE is_assistant = 1").run();
    }

    this.db
      .prepare(
        `UPDATE agents
         SET name = ?, is_assistant = ?, engine = ?, model = ?, workdir = ?, session_id = ?, last_error = ?
         WHERE id = ?`,
      )
      .run(
        nextName,
        nextIsAssistant ? 1 : 0,
        nextEngine,
        nextModel,
        nextWorkdir,
        nextSessionId,
        nextError,
        existing.id,
      );

    if (patch.rolePrompt !== undefined) {
      writeAgentRole(this.homeDir, existing.handle, patch.rolePrompt);
    }
    if (nextIsAssistant) {
      this.ensureAssistantChannel(existing.id);
    }
    return this.getAgent(existing.id, true);
  }

  updateAgentSession(agentId: string, sessionId: string | null): void {
    this.db.prepare("UPDATE agents SET session_id = ? WHERE id = ?").run(sessionId, agentId);
  }

  updateAgentStatus(agentId: string, status: AgentStatus, lastError?: string | null): void {
    if (lastError !== undefined) {
      this.db
        .prepare("UPDATE agents SET status = ?, last_error = ? WHERE id = ?")
        .run(status, lastError, agentId);
    } else {
      this.db.prepare("UPDATE agents SET status = ? WHERE id = ?").run(status, agentId);
    }
  }

  updateAgentError(agentId: string, lastError: string | null): void {
    this.db.prepare("UPDATE agents SET last_error = ? WHERE id = ?").run(lastError, agentId);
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
      isAssistant: Number(row.is_assistant ?? 0) === 1,
      engine: String(row.engine),
      model: row.model ? String(row.model) : null,
      workdir: String(row.workdir),
      sessionId: row.session_id ? String(row.session_id) : null,
      status: (row.status as AgentStatus) || "idle",
      lastError: row.last_error ? String(row.last_error) : null,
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
      .prepare(
        `SELECT c.*,
                (SELECT COUNT(*) FROM tasks t WHERE t.channel_id = c.id AND t.status IN ('todo', 'doing')) AS open_task_count
         FROM channels c
         ORDER BY c.is_direct DESC, c.created_at ASC`,
      )
      .all() as Record<string, unknown>[];
    if (rows.length === 0) return [];

    const allMembers = this.db
      .prepare("SELECT channel_id, agent_id FROM channel_agents ORDER BY rowid ASC")
      .all() as { channel_id: string; agent_id: string }[];
    const membersByChannel = new Map<string, string[]>();
    for (const m of allMembers) {
      let arr = membersByChannel.get(m.channel_id);
      if (!arr) {
        arr = [];
        membersByChannel.set(m.channel_id, arr);
      }
      arr.push(m.agent_id);
    }

    return rows.map((r) => {
      const id = String(r.id);
      return {
        id,
        name: String(r.name),
        isDirect: Number(r.is_direct ?? 0) === 1,
        workdir: r.workdir ? String(r.workdir) : null,
        taskSeq: Number(r.task_seq),
        openTaskCount: Number(r.open_task_count ?? 0),
        agentIds: membersByChannel.get(id) ?? [],
        createdAt: Number(r.created_at),
      };
    });
  }

  getChannel(idOrName: string): ChannelRecord | null {
    const clean = idOrName.trim().replace(/^#+/, "");
    const row = this.db
      .prepare(
        `SELECT c.*,
                (SELECT COUNT(*) FROM tasks t WHERE t.channel_id = c.id AND t.status IN ('todo', 'doing')) AS open_task_count
         FROM channels c
         WHERE c.id = ? OR c.name = ?
         LIMIT 1`,
      )
      .get(clean, clean.toLowerCase()) as Record<string, unknown> | undefined;
    return row ? this.hydrateChannel(row) : null;
  }

  isAgentInChannel(channelId: string, agentId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM channel_agents WHERE channel_id = ? AND agent_id = ? LIMIT 1")
      .get(channelId, agentId) as { ok: number } | undefined;
    return Boolean(row);
  }

  listChannelsForAgent(agentId: string): ChannelRecord[] {
    const rows = this.db
      .prepare(
        `SELECT c.* FROM channels c
         JOIN channel_agents ca ON ca.channel_id = c.id
         WHERE ca.agent_id = ?
         ORDER BY c.is_direct DESC, c.created_at ASC`,
      )
      .all(agentId) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateChannel(r));
  }

  createChannel(input: {
    name: string;
    isDirect?: boolean;
    workdir?: string | null;
    agentIds?: string[];
  }): ChannelRecord {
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
      .prepare(
        "INSERT INTO channels (id, name, is_direct, workdir, task_seq, created_at) VALUES (?, ?, ?, ?, 0, ?)",
      )
      .run(id, name, input.isDirect ? 1 : 0, workdir, now);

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
    const uniqueIds = [...new Set(agentIds)];
    const currentSeq = this.getLatestChannelSeq(channelId);

    this.db.prepare("DELETE FROM channel_agents WHERE channel_id = ?").run(channelId);
    const insertMember = this.db.prepare(
      "INSERT OR IGNORE INTO channel_agents (channel_id, agent_id, last_read_seq) VALUES (?, ?, ?)",
    );
    const ensureCursor = this.db.prepare(
      "INSERT OR IGNORE INTO agent_cursors (channel_id, agent_id, last_read_seq) VALUES (?, ?, ?)",
    );
    for (const agentId of uniqueIds) {
      const existingCursor = this.getAgentReadCursor(channelId, agentId);
      const initialSeq = existingCursor > 0 ? existingCursor : currentSeq;
      insertMember.run(channelId, agentId, initialSeq);
      ensureCursor.run(channelId, agentId, initialSeq);
    }
  }

  listChannelAgents(channelId: string): AgentRecord[] {
    const rows = this.db
      .prepare(
        `SELECT a.* FROM agents a
         JOIN channel_agents ca ON ca.agent_id = a.id
         WHERE ca.channel_id = ?
         ORDER BY a.is_assistant DESC, a.created_at ASC`,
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
    const openTaskCount =
      row.open_task_count !== undefined
        ? Number(row.open_task_count)
        : Number(
            (
              this.db
                .prepare("SELECT COUNT(*) AS c FROM tasks WHERE channel_id = ? AND status IN ('todo', 'doing')")
                .get(id) as { c: number }
            ).c,
          );
    return {
      id,
      name: String(row.name),
      isDirect: Number(row.is_direct ?? 0) === 1,
      workdir: row.workdir ? String(row.workdir) : null,
      taskSeq: Number(row.task_seq),
      openTaskCount,
      agentIds: memberRows.map((m) => m.agent_id),
      createdAt: Number(row.created_at),
    };
  }

  // ==========================================================================
  // Messages, Read Cursors & Full-Text Search (FTS5 + LIKE fallback)
  // ==========================================================================

  getLatestChannelSeq(channelId: string): number {
    const row = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE channel_id = ?")
      .get(channelId) as { max_seq: number };
    return Number(row?.max_seq ?? 0);
  }

  hasAgentReadCursor(channelId: string, agentId: string): boolean {
    const row = this.db
      .prepare("SELECT 1 AS ok FROM agent_cursors WHERE channel_id = ? AND agent_id = ? LIMIT 1")
      .get(channelId, agentId) as { ok: number } | undefined;
    return Boolean(row);
  }

  getAgentReadCursor(channelId: string, agentId: string): number {
    const row = this.db
      .prepare("SELECT last_read_seq FROM agent_cursors WHERE channel_id = ? AND agent_id = ?")
      .get(channelId, agentId) as { last_read_seq: number } | undefined;
    if (row !== undefined) {
      return Number(row.last_read_seq ?? 0);
    }
    const legacy = this.db
      .prepare("SELECT last_read_seq FROM channel_agents WHERE channel_id = ? AND agent_id = ?")
      .get(channelId, agentId) as { last_read_seq: number } | undefined;
    return Number(legacy?.last_read_seq ?? 0);
  }

  advanceAgentReadCursor(channelId: string, agentId: string, seq: number): void {
    this.db
      .prepare(
        `INSERT INTO agent_cursors (channel_id, agent_id, last_read_seq)
         VALUES (?, ?, ?)
         ON CONFLICT(channel_id, agent_id) DO UPDATE SET
           last_read_seq = MAX(agent_cursors.last_read_seq, excluded.last_read_seq)`,
      )
      .run(channelId, agentId, seq);
    this.db
      .prepare(
        `UPDATE channel_agents
         SET last_read_seq = MAX(last_read_seq, ?)
         WHERE channel_id = ? AND agent_id = ?`,
      )
      .run(seq, channelId, agentId);
  }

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
    if (rows.length === 0) return [];

    const agentsById = new Map(this.listAgents(false).map((a) => [a.id, a]));
    const tasksById = new Map(this.listTasks(channelId).map((t) => [t.id, t]));

    return rows.map((row) => {
      const senderKind = row.sender_kind as SenderKind;
      const senderId = String(row.sender_id);
      let senderName = senderKind === "human" ? "我" : "系统";
      let senderHandle = senderKind === "human" ? "me" : "system";
      let senderEngine: string | null = null;
      if (senderKind === "agent") {
        const ag = agentsById.get(senderId);
        if (ag) {
          senderName = ag.name;
          senderHandle = ag.handle;
          senderEngine = ag.engine;
        } else {
          senderName = senderId;
          senderHandle = senderId;
        }
      }
      const taskId = row.task_id ? String(row.task_id) : null;
      return {
        seq: Number(row.seq),
        channelId: String(row.channel_id),
        senderKind,
        senderId,
        senderName,
        senderHandle,
        senderEngine,
        content: String(row.content),
        taskId,
        task: taskId ? (tasksById.get(taskId) ?? this.getTaskById(taskId)) : null,
        hops: Number(row.hops ?? 0),
        createdAt: Number(row.created_at),
      };
    });
  }

  searchTasks(params: { query: string; channelIds?: string[]; limit?: number }): TaskRecord[] {
    const q = params.query.trim();
    if (!q) return [];
    if (params.channelIds && params.channelIds.length === 0) return [];
    const limit = Math.min(Math.max(params.limit ?? 15, 1), 50);
    const channelFilter =
      params.channelIds && params.channelIds.length > 0
        ? `AND t.channel_id IN (${params.channelIds.map(() => "?").join(", ")})`
        : "";
    const numMatch = /^#?(\d+)$/.exec(q);
    const numClause = numMatch ? "OR t.number = ?" : "";
    const numArgs = numMatch ? [Number(numMatch[1])] : [];

    const rows = this.db
      .prepare(
        `SELECT t.*, c.name AS channel_name, a.handle AS assignee_handle
         FROM tasks t
         JOIN channels c ON c.id = t.channel_id
         LEFT JOIN agents a ON a.id = t.assignee_id
         WHERE (t.title LIKE ? ${numClause}) ${channelFilter}
         ORDER BY CASE t.status WHEN 'doing' THEN 0 WHEN 'todo' THEN 1 ELSE 2 END, t.updated_at DESC
         LIMIT ?`,
      )
      .all(`%${q}%`, ...numArgs, ...(params.channelIds ?? []), limit) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateTask(r));
  }

  searchMessages(params: {
    query: string;
    channelIds?: string[];
    limit?: number;
  }): SearchHit[] {
    const q = params.query.trim();
    if (!q) return [];
    const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
    if (params.channelIds && params.channelIds.length === 0) return [];

    const channelFilterSql =
      params.channelIds && params.channelIds.length > 0
        ? `AND m.channel_id IN (${params.channelIds.map(() => "?").join(", ")})`
        : "";
    const channelArgs = params.channelIds ?? [];

    let rows: Record<string, unknown>[] = [];
    // Trigram FTS5 requires >= 3 characters per token
    if (q.length >= 3) {
      const ftsSafe = `"${q.replaceAll('"', '""')}"`;
      try {
        rows = this.db
          .prepare(
            `SELECT m.*, c.name AS channel_name
             FROM messages_fts f
             JOIN messages m ON m.seq = f.rowid
             JOIN channels c ON c.id = m.channel_id
             WHERE messages_fts MATCH ? ${channelFilterSql}
             ORDER BY m.seq DESC
             LIMIT ?`,
          )
          .all(ftsSafe, ...channelArgs, limit) as Record<string, unknown>[];
      } catch {
        rows = [];
      }
    }

    if (rows.length === 0) {
      rows = this.db
        .prepare(
          `SELECT m.*, c.name AS channel_name
           FROM messages m
           JOIN channels c ON c.id = m.channel_id
           WHERE m.content LIKE ? ${channelFilterSql}
           ORDER BY m.seq DESC
           LIMIT ?`,
        )
        .all(`%${q}%`, ...channelArgs, limit) as Record<string, unknown>[];
    }

    return rows.map((r) => {
      const msg = this.hydrateMessage(r);
      return {
        seq: msg.seq,
        channelId: msg.channelId,
        channelName: String(r.channel_name),
        senderKind: msg.senderKind,
        senderId: msg.senderId,
        senderName: msg.senderName,
        senderHandle: msg.senderHandle,
        content: msg.content,
        snippet: buildSnippet(msg.content, q),
        taskId: msg.taskId,
        createdAt: msg.createdAt,
      };
    });
  }

  private hydrateMessage(row: Record<string, unknown>): MessageRecord {
    const senderKind = row.sender_kind as SenderKind;
    const senderId = String(row.sender_id);
    let senderName = senderKind === "human" ? "我" : "系统";
    let senderHandle = senderKind === "human" ? "me" : "system";
    let senderEngine: string | null = null;
    if (senderKind === "agent") {
      const ag = this.getAgent(senderId, false);
      if (ag) {
        senderName = ag.name;
        senderHandle = ag.handle;
        senderEngine = ag.engine;
      } else {
        senderName = senderId;
        senderHandle = senderId;
      }
    }
    const taskId = row.task_id ? String(row.task_id) : null;
    return {
      seq: Number(row.seq),
      channelId: String(row.channel_id),
      senderKind,
      senderId,
      senderName,
      senderHandle,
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
      .prepare(
        `SELECT t.*, c.name AS channel_name, a.handle AS assignee_handle
         FROM tasks t
         JOIN channels c ON c.id = t.channel_id
         LEFT JOIN agents a ON a.id = t.assignee_id
         WHERE t.id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;
    return row ? this.hydrateTask(row) : null;
  }

  getTaskByChannelAndNumber(channelId: string, numOrId: string | number): TaskRecord | null {
    const raw = String(numOrId).trim().replace(/^#+/, "");
    const asNum = Number(raw);
    if (Number.isInteger(asNum) && asNum > 0) {
      const row = this.db
        .prepare(
          `SELECT t.*, c.name AS channel_name, a.handle AS assignee_handle
           FROM tasks t
           JOIN channels c ON c.id = t.channel_id
           LEFT JOIN agents a ON a.id = t.assignee_id
           WHERE t.channel_id = ? AND t.number = ?`,
        )
        .get(channelId, asNum) as Record<string, unknown> | undefined;
      if (row) return this.hydrateTask(row);
    }
    return this.getTaskById(raw);
  }

  listTasks(channelId: string): TaskRecord[] {
    const rows = this.db
      .prepare(
        `SELECT t.*, c.name AS channel_name, a.handle AS assignee_handle
         FROM tasks t
         JOIN channels c ON c.id = t.channel_id
         LEFT JOIN agents a ON a.id = t.assignee_id
         WHERE t.channel_id = ?
         ORDER BY t.number DESC`,
      )
      .all(channelId) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateTask(r));
  }

  listAllTasks(filters?: {
    channelIds?: string[];
    status?: TaskStatus;
    assigneeId?: string;
  }): TaskRecord[] {
    if (filters?.channelIds && filters.channelIds.length === 0) return [];
    const clauses: string[] = ["1 = 1"];
    const args: (string | number)[] = [];
    if (filters?.channelIds?.length) {
      clauses.push(`t.channel_id IN (${filters.channelIds.map(() => "?").join(", ")})`);
      args.push(...filters.channelIds);
    }
    if (filters?.status) {
      clauses.push("t.status = ?");
      args.push(filters.status);
    }
    if (filters?.assigneeId) {
      clauses.push("t.assignee_id = ?");
      args.push(filters.assigneeId);
    }
    const rows = this.db
      .prepare(
        `SELECT t.*, c.name AS channel_name, a.handle AS assignee_handle
         FROM tasks t
         JOIN channels c ON c.id = t.channel_id
         LEFT JOIN agents a ON a.id = t.assignee_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY t.updated_at DESC, t.number DESC`,
      )
      .all(...args) as Record<string, unknown>[];
    return rows.map((r) => this.hydrateTask(r));
  }

  findActiveTaskForAgent(channelId: string, agentId: string): TaskRecord | null {
    const row = this.db
      .prepare(
        `SELECT t.*, c.name AS channel_name, a.handle AS assignee_handle
         FROM tasks t
         JOIN channels c ON c.id = t.channel_id
         LEFT JOIN agents a ON a.id = t.assignee_id
         WHERE t.channel_id = ? AND t.assignee_id = ? AND t.status = 'doing'
         ORDER BY t.updated_at DESC LIMIT 1`,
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
      channelName: row.channel_name ? String(row.channel_name) : undefined,
      number: Number(row.number),
      title: String(row.title),
      status: row.status as TaskStatus,
      assigneeId: row.assignee_id ? String(row.assignee_id) : null,
      assigneeHandle: row.assignee_handle ? String(row.assignee_handle) : null,
      sourceSeq: row.source_seq ? Number(row.source_seq) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }
}
