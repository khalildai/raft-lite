import type {
  AgentRecord,
  BootstrapResponse,
  ChannelRecord,
  EngineInfo,
  GlobalSearchResponse,
  MessageRecord,
  ModelOption,
  RealtimeEvent,
  SearchHit,
  TaskLogRecord,
  TaskRecord,
  TaskStatus,
} from "../../src/shared/types.ts";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("X-RaftLite-UI", "1");
  if (init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(url, {
    ...init,
    credentials: "same-origin",
    headers,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text.trim().length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    let errMsg = `请求失败 (${res.status})`;
    if (isObject(parsed)) {
      if (typeof parsed.error === "string" && parsed.error.trim()) {
        errMsg = parsed.error;
      } else if (typeof parsed.message === "string" && parsed.message.trim()) {
        errMsg = parsed.message;
      }
    } else if (typeof parsed === "string" && parsed.trim()) {
      errMsg = parsed.trim().slice(0, 200);
    }
    throw new ApiError(errMsg, res.status);
  }

  return parsed as T;
}

function unwrapArray<T>(raw: unknown, key: string): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (isObject(raw) && Array.isArray(raw[key])) {
    return raw[key] as T[];
  }
  return [];
}

function unwrapEntity<T>(raw: unknown, key: string): T {
  if (isObject(raw) && key in raw && raw[key] !== undefined) {
    return raw[key] as T;
  }
  return raw as T;
}

export const api = {
  async bootstrap(): Promise<BootstrapResponse> {
    const raw = await requestJson<unknown>("/api/bootstrap");
    if (isObject(raw)) {
      return {
        channels: unwrapArray<ChannelRecord>(raw, "channels"),
        agents: unwrapArray<AgentRecord>(raw, "agents"),
        engines: unwrapArray<EngineInfo>(raw, "engines"),
        assistantChannelId:
          typeof raw.assistantChannelId === "string" ? raw.assistantChannelId : null,
      };
    }
    return { channels: [], agents: [], engines: [], assistantChannelId: null };
  },

  async setupAssistant(input: {
    name?: string;
    engine: string;
    model?: string | null;
    apiKey?: string | null;
  }): Promise<{ assistant: AgentRecord; channel: ChannelRecord; engines: EngineInfo[] }> {
    return requestJson<{ assistant: AgentRecord; channel: ChannelRecord; engines: EngineInfo[] }>(
      "/api/assistant/setup",
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
  },

  async setEngineCredentials(
    engineId: string,
    apiKey: string | null,
  ): Promise<{ ok: boolean; engine: EngineInfo }> {
    return requestJson<{ ok: boolean; engine: EngineInfo }>(
      `/api/engines/${encodeURIComponent(engineId)}/credentials`,
      {
        method: "POST",
        body: JSON.stringify({ apiKey }),
      },
    );
  },

  async listEngines(refresh = false): Promise<EngineInfo[]> {
    const query = refresh ? "?refresh=1" : "";
    const raw = await requestJson<unknown>(`/api/engines${query}`);
    return unwrapArray<EngineInfo>(raw, "engines");
  },

  async listEngineModels(engineId: string): Promise<ModelOption[]> {
    const raw = await requestJson<unknown>(`/api/engines/${encodeURIComponent(engineId)}/models`);
    return unwrapArray<ModelOption>(raw, "models");
  },

  async createAgent(input: {
    name: string;
    handle?: string;
    engine: string;
    model?: string | null;
    workdir: string;
    rolePrompt?: string;
  }): Promise<AgentRecord> {
    const raw = await requestJson<unknown>("/api/agents", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return unwrapEntity<AgentRecord>(raw, "agent");
  },

  async updateAgent(
    id: string,
    patch: {
      name?: string;
      engine?: string;
      model?: string | null;
      workdir?: string;
      rolePrompt?: string;
    },
  ): Promise<AgentRecord> {
    const raw = await requestJson<unknown>(`/api/agents/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    return unwrapEntity<AgentRecord>(raw, "agent");
  },

  async stopAgent(id: string): Promise<AgentRecord | null> {
    const raw = await requestJson<unknown>(`/api/agents/${encodeURIComponent(id)}/stop`, {
      method: "POST",
    });
    if (isObject(raw) && isObject(raw.agent)) {
      return raw.agent as unknown as AgentRecord;
    }
    return null;
  },

  async resetAgentSession(id: string): Promise<AgentRecord | null> {
    const raw = await requestJson<unknown>(
      `/api/agents/${encodeURIComponent(id)}/reset-session`,
      { method: "POST" },
    );
    if (isObject(raw) && isObject(raw.agent)) {
      return raw.agent as unknown as AgentRecord;
    }
    return null;
  },

  async deleteAgent(id: string): Promise<void> {
    await requestJson<unknown>(`/api/agents/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async createChannel(input: {
    name: string;
    workdir?: string | null;
    agentIds: string[];
  }): Promise<ChannelRecord> {
    const raw = await requestJson<unknown>("/api/channels", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return unwrapEntity<ChannelRecord>(raw, "channel");
  },

  async updateChannel(
    id: string,
    patch: {
      name?: string;
      workdir?: string | null;
      agentIds?: string[];
    },
  ): Promise<ChannelRecord> {
    const raw = await requestJson<unknown>(`/api/channels/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    return unwrapEntity<ChannelRecord>(raw, "channel");
  },

  async deleteChannel(id: string): Promise<void> {
    await requestJson<unknown>(`/api/channels/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async listMessages(channelId: string, limit = 100): Promise<MessageRecord[]> {
    const raw = await requestJson<unknown>(
      `/api/channels/${encodeURIComponent(channelId)}/messages?limit=${limit}`,
    );
    return unwrapArray<MessageRecord>(raw, "messages");
  },

  async sendMessage(
    channelId: string,
    input: { content: string; taskId?: string },
  ): Promise<MessageRecord> {
    const raw = await requestJson<unknown>(
      `/api/channels/${encodeURIComponent(channelId)}/messages`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return unwrapEntity<MessageRecord>(raw, "message");
  },

  async listTasks(channelId: string): Promise<TaskRecord[]> {
    const raw = await requestJson<unknown>(
      `/api/channels/${encodeURIComponent(channelId)}/tasks`,
    );
    return unwrapArray<TaskRecord>(raw, "tasks");
  },

  async createTask(
    channelId: string,
    input: {
      title: string;
      assigneeId?: string | null;
      sourceSeq?: number | null;
      status?: TaskStatus;
    },
  ): Promise<TaskRecord> {
    const raw = await requestJson<unknown>(
      `/api/channels/${encodeURIComponent(channelId)}/tasks`,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
    return unwrapEntity<TaskRecord>(raw, "task");
  },

  async updateTask(
    taskId: string,
    patch: {
      title?: string;
      status?: TaskStatus;
      assigneeId?: string | null;
    },
  ): Promise<TaskRecord> {
    const raw = await requestJson<unknown>(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    return unwrapEntity<TaskRecord>(raw, "task");
  },

  async listTaskLogs(taskId: string): Promise<TaskLogRecord[]> {
    const raw = await requestJson<unknown>(
      `/api/tasks/${encodeURIComponent(taskId)}/logs`,
    );
    return unwrapArray<TaskLogRecord>(raw, "logs");
  },

  async search(query: string, limit = 20): Promise<GlobalSearchResponse> {
    const qs = new URLSearchParams({ q: query, limit: String(limit) });
    const raw = await requestJson<unknown>(`/api/search?${qs.toString()}`);
    if (isObject(raw)) {
      const messages = unwrapArray<SearchHit>(raw, "messages");
      const fallbackHits = messages.length > 0 ? messages : unwrapArray<SearchHit>(raw, "hits");
      return {
        query: typeof raw.query === "string" ? raw.query : query,
        messages: fallbackHits,
        tasks: unwrapArray<TaskRecord>(raw, "tasks"),
      };
    }
    return { query, messages: [], tasks: [] };
  },
};

const KNOWN_SSE_TYPES: ReadonlyArray<RealtimeEvent["type"]> = [
  "message:created",
  "task:upserted",
  "task:log",
  "agent:status",
  "channel:upserted",
  "channel:deleted",
  "agent:upserted",
  "agent:deleted",
  "sync:required",
];

export function subscribeRealtimeEvents(
  onEvent: (event: RealtimeEvent) => void,
  onConnectionChange?: (connected: boolean) => void,
): () => void {
  let closed = false;
  let es: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEventId = 0;

  const dispatchRaw = (
    rawData: string,
    rawEventId?: string,
    fallbackType?: RealtimeEvent["type"],
  ) => {
    if (rawEventId) {
      const parsedId = Number(rawEventId);
      if (Number.isFinite(parsedId) && parsedId > 0) {
        lastEventId = Math.max(lastEventId, parsedId);
      }
    }
    if (!rawData || !rawData.trim()) return;
    try {
      const parsed = JSON.parse(rawData);
      if (!isObject(parsed)) return;
      const eventType = (typeof parsed.type === "string" ? parsed.type : fallbackType) as
        | RealtimeEvent["type"]
        | undefined;
      if (!eventType || !KNOWN_SSE_TYPES.includes(eventType)) return;
      onEvent({ ...parsed, type: eventType } as RealtimeEvent);
    } catch {
      // Ignore heartbeat comments or malformed frames
    }
  };

  const connect = () => {
    if (closed) return;
    const url = lastEventId > 0 ? `/api/events?since=${lastEventId}` : "/api/events";
    es = new EventSource(url);

    es.onopen = () => {
      onConnectionChange?.(true);
    };

    es.onmessage = (ev) => {
      dispatchRaw(ev.data, ev.lastEventId);
    };

    for (const eventType of KNOWN_SSE_TYPES) {
      es.addEventListener(eventType, (ev) => {
        const msgEv = ev as MessageEvent;
        dispatchRaw(msgEv.data, msgEv.lastEventId, eventType);
      });
    }

    es.onerror = () => {
      onConnectionChange?.(false);
      if (es) {
        es.close();
        es = null;
      }
      if (!closed && retryTimer === null) {
        retryTimer = setTimeout(() => {
          retryTimer = null;
          connect();
        }, 1800);
      }
    };
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (es) {
      es.close();
      es = null;
    }
  };
}
