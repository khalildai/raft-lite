/**
 * Shared contracts for Raft Lite across Store, EngineHost, Coordinator, HTTP/SSE API, CLI, and Web UI.
 */

export type AgentStatus = "idle" | "working" | "error";
export type TaskStatus = "todo" | "doing" | "done";
export type SenderKind = "human" | "agent" | "system";
export type StepKind = "read" | "edit" | "bash" | "tool" | "note";
export type CallerScope = "owner" | "assistant" | "worker";

export interface AgentRecord {
  id: string;
  handle: string;       // lowercase slug without '@', e.g. 'ajie'
  name: string;         // display name, e.g. '阿杰'
  isAssistant?: boolean;// true for the single Chief Assistant agent
  engine: string;       // OAR runtime id, e.g. 'claude' | 'codex' | 'kimi' | 'opencode'
  model: string | null;
  workdir: string;      // default working directory
  sessionId: string | null;
  status: AgentStatus;
  activityDetail?: string | null; // ephemeral live status line, e.g. '$ pnpm vitest run...'
  lastError?: string | null;      // persisted + live error reason for diagnostics
  rolePrompt?: string;            // loaded from ~/.raftlite/agents/<handle>/ROLE.md
  memoryPreview?: string;         // loaded from ~/.raftlite/agents/<handle>/MEMORY.md
  createdAt: number;
}

export interface ChannelRecord {
  id: string;
  name: string;         // channel slug without '#', e.g. 'search-v2'
  isDirect?: boolean;   // true for 1v1 direct channels such as '#assistant'
  workdir: string | null;
  taskSeq: number;
  openTaskCount?: number; // count of unfinished tasks ('todo' + 'doing')
  agentIds: string[];   // member agent IDs
  createdAt: number;
}

export interface TaskRecord {
  id: string;
  channelId: string;
  channelName?: string;
  number: number;       // sequential per channel: 1, 2, ...
  title: string;
  status: TaskStatus;
  assigneeId: string | null;
  assigneeHandle?: string | null;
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
  senderHandle?: string;
  senderEngine?: string | null;
  content: string;
  taskId: string | null;
  task?: TaskRecord | null; // hydrated linked task if taskId is present
  hops: number;         // 0 for human, +1 per agent handoff; capped at MAX_AGENT_HOPS (4)
  createdAt: number;
}

export interface SearchHit {
  seq: number;
  channelId: string;
  channelName: string;
  senderKind: SenderKind;
  senderId: string;
  senderName: string;
  senderHandle?: string;
  content: string;
  snippet: string;
  taskId: string | null;
  createdAt: number;
}

export interface OverviewSnapshot {
  scope: CallerScope;
  engines: {
    readyCount: number;
    readyIds: string[];
    installedIds: string[];
    totalCount: number;
  };
  assistant: {
    id: string;
    handle: string;
    name: string;
    engine: string;
    model: string | null;
    status: AgentStatus;
    lastError: string | null;
    channelId: string | null;
  } | null;
  agents: Array<{
    id: string;
    handle: string;
    name: string;
    isAssistant: boolean;
    engine: string;
    model: string | null;
    workdir: string;
    status: AgentStatus;
    activityDetail: string | null;
    lastError: string | null;
  }>;
  channels: Array<{
    id: string;
    name: string;
    isDirect: boolean;
    workdir: string | null;
    agentHandles: string[];
    tasks: { todo: number; doing: number; done: number };
    latestSeq: number;
  }>;
}

export const MAX_AGENT_HOPS = 4;

// ============================================================================
// Engine Host Contracts (implemented on top of @botiverse/oar)
// ============================================================================

export interface ModelOption {
  id: string;
  name: string;
  isDefault?: boolean;
}

export interface EngineInfo {
  id: string;           // e.g. 'claude', 'codex', 'kimi', 'opencode', 'dsh'
  name: string;         // e.g. 'Claude Code', 'DeepSeek Harness'
  available: boolean;   // binary installed on machine
  authenticated: boolean;
  hasApiKey?: boolean;  // true if an API key is configured in ~/.raftlite/secrets.json
  apiKeyEnv?: string;   // e.g. 'DEEPSEEK_API_KEY'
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
  setEngineApiKey?(engineId: string, apiKey: string | null): Promise<EngineInfo | null>;
  openSession(options: EngineSessionOpenOptions, callbacks: EngineSessionCallbacks): Promise<EngineSession>;
}

// ============================================================================
// Coordinator Contract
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
  stopAgentTurn(agentId: string): Promise<boolean>;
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
  assistantChannelId?: string | null;
}

export interface GlobalSearchResponse {
  query: string;
  messages: SearchHit[];
  tasks: TaskRecord[];
}

export type RealtimeEvent =
  | { type: "message:created"; message: MessageRecord }
  | { type: "task:upserted"; task: TaskRecord }
  | { type: "task:log"; log: TaskLogRecord }
  | { type: "agent:status"; agentId: string; status: AgentStatus; activityDetail: string | null; lastError: string | null }
  | { type: "channel:upserted"; channel: ChannelRecord }
  | { type: "channel:deleted"; channelId: string }
  | { type: "agent:upserted"; agent: AgentRecord }
  | { type: "agent:deleted"; agentId: string }
  | { type: "sync:required" };
