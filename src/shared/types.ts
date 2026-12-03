/**
 * Shared contracts for Raft Lite V1 across Store, EngineHost, Coordinator, HTTP/SSE API, CLI, and Web UI.
 */

export type AgentStatus = "idle" | "working" | "error";
export type TaskStatus = "todo" | "doing" | "done";
export type SenderKind = "human" | "agent" | "system";
export type StepKind = "read" | "edit" | "bash" | "tool" | "note";

export interface AgentRecord {
  id: string;
  handle: string;       // lowercase slug without '@', e.g. 'ajie'
  name: string;         // display name, e.g. '阿杰'
  engine: string;       // OAR runtime id, e.g. 'claude' | 'codex' | 'kimi' | 'opencode'
  model: string | null;
  workdir: string;      // default working directory
  sessionId: string | null;
  status: AgentStatus;
  activityDetail?: string | null; // ephemeral live status line, e.g. '$ pnpm vitest run...'
  lastError?: string | null;
  rolePrompt?: string;            // loaded from ~/.raftlite/agents/<handle>/ROLE.md
  memoryPreview?: string;         // loaded from ~/.raftlite/agents/<handle>/MEMORY.md
  createdAt: number;
}

export interface ChannelRecord {
  id: string;
  name: string;         // channel slug without '#', e.g. 'search-v2'
  workdir: string | null;
  taskSeq: number;
  agentIds: string[];   // member agent IDs
  createdAt: number;
}

export interface TaskRecord {
  id: string;
  channelId: string;
  number: number;       // sequential per channel: 1, 2, ...
  title: string;
  status: TaskStatus;
  assigneeId: string | null;
  sourceSeq: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface TaskLogRecord {
  id: number;
  taskId: string;
  agentId: string;
  stepKind: StepKind;
  detail: string;
  createdAt: number;
}

export interface MessageRecord {
  seq: number;
  channelId: string;
  senderKind: SenderKind;
  senderId: string;     // 'me' for human, agent.id for agent, 'system' for system
  senderName: string;   // resolved display name ('我' or agent.name)
  senderEngine?: string | null;
  content: string;
  taskId: string | null;
  task?: TaskRecord | null; // hydrated linked task if taskId is present
  hops: number;         // 0 for human, +1 per agent handoff; capped at MAX_AGENT_HOPS (4)
  createdAt: number;
}

export const MAX_AGENT_HOPS = 4;

// ============================================================================
// Engine Host Contracts (implemented by Track B on top of @botiverse/oar)
// ============================================================================

export interface ModelOption {
  id: string;
  name: string;
  isDefault?: boolean;
}

export interface EngineInfo {
  id: string;           // e.g. 'claude', 'codex', 'kimi', 'opencode'
  name: string;         // e.g. 'Claude Code'
  available: boolean;   // binary installed on machine
  authenticated: boolean;
  version?: string;
  binaryPath?: string;
  statusNote?: string;  // human-readable status note
  models: ModelOption[];
}

export interface EngineSessionOpenOptions {
  engine: string;
  model?: string | null;
  cwd: string;
  resumeSessionId?: string | null;
  appendSystemPrompt: string;
  env: Record<string, string>;
}

export interface EngineTurnResult {
  kind: "completed" | "failed" | "aborted";
  error?: string;
}

export interface EngineSessionCallbacks {
  onSessionId?(sessionId: string): void;
  onActivity?(kind: "thinking" | "tool", stepKind: StepKind, detail: string): void;
  onTurnEnded?(result: EngineTurnResult): void;
}

export interface EngineSession {
  readonly sessionId: string | null;
  readonly resumed: boolean;
  deliver(prompt: string, inputId: string): Promise<{ outcome: "prompted" | "steered" | "queued" | "rejected"; reason?: string }>;
  abort(): Promise<void>;
  dispose(): Promise<void>;
}

export interface EngineHost {
  listEngines(refresh?: boolean): Promise<EngineInfo[]>;
  listModels(engineId: string): Promise<ModelOption[]>;
  openSession(options: EngineSessionOpenOptions, callbacks: EngineSessionCallbacks): Promise<EngineSession>;
}

// ============================================================================
// Coordinator Contract (implemented by Track B, consumed by Track A HTTP/API)
// ============================================================================

export interface WakeRequest {
  agentId: string;
  channelId: string;
  triggerSeq: number;
  triggerHops: number;
}

export interface ActiveAgentTokenContext {
  agentId: string;
  defaultChannelId?: string;
  triggerHops: number;
}

export interface AgentCoordinator {
  enqueueWake(req: WakeRequest): void;
  resolveAgentToken(token: string): ActiveAgentTokenContext | null;
  issueStaticAgentToken(agentId: string, triggerHops?: number): string;
  resetAgentSession(agentId: string): Promise<void>;
  getAgentLiveState(agentId: string): { status: AgentStatus; activityDetail: string | null; lastError: string | null };
  shutdown(): Promise<void>;
}

// ============================================================================
// REST & Realtime SSE Payloads
// ============================================================================

export interface BootstrapResponse {
  channels: ChannelRecord[];
  agents: AgentRecord[];
  engines: EngineInfo[];
}

export type RealtimeEvent =
  | { type: "message:created"; message: MessageRecord }
  | { type: "task:upserted"; task: TaskRecord }
  | { type: "task:log"; log: TaskLogRecord }
  | { type: "agent:status"; agentId: string; status: AgentStatus; activityDetail: string | null; lastError: string | null }
  | { type: "channel:upserted"; channel: ChannelRecord }
  | { type: "channel:deleted"; channelId: string }
  | { type: "agent:upserted"; agent: AgentRecord }
  | { type: "agent:deleted"; agentId: string };
