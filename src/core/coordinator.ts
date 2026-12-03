import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import type { RaftLiteStore } from "../db/store.ts";
import type {
  ActiveAgentTokenContext,
  AgentCoordinator,
  AgentStatus,
  EngineHost,
  EngineSession,
  StepKind,
  WakeRequest,
} from "../shared/types.ts";
import { buildAgentSystemPrompt, buildWakePrompt } from "./agentGuide.ts";
import type { RealtimeEventBus } from "./eventBus.ts";
import {
  agentHomeDir,
  ensureCliBinDir,
  readAgentMemory,
  readAgentRole,
  writeAgentCliWrapper,
} from "./workspace.ts";

interface PendingChannelWake {
  channelId: string;
  maxSeq: number;
  maxHops: number;
  count: number;
}

interface AgentRuntimeSlot {
  token: string;
  session: EngineSession | null;
  sessionKey: string | null;
  activeChannelId: string | null;
  turnRunning: boolean;
  status: AgentStatus;
  activityDetail: string | null;
  lastError: string | null;
  pendingByChannel: Map<string, PendingChannelWake>;
  coalesceTimer: NodeJS.Timeout | null;
  watchdogTimer: NodeJS.Timeout | null;
}

export interface CoordinatorOptions {
  store: RaftLiteStore;
  engineHost: EngineHost;
  eventBus: RealtimeEventBus;
  serverUrl: () => string;
  cliEntryPath: string;
  coalesceMs?: number;
  turnTimeoutMs?: number;
}

export function createAgentCoordinator(opts: CoordinatorOptions): AgentCoordinator {
  const {
    store,
    engineHost,
    eventBus,
    serverUrl,
    cliEntryPath,
    coalesceMs = 350,
    turnTimeoutMs = 10 * 60_000,
  } = opts;

  ensureCliBinDir(store.homeDir, cliEntryPath);

  const slots = new Map<string, AgentRuntimeSlot>();
  const tokens = new Map<string, ActiveAgentTokenContext>();
  let shuttingDown = false;

  function getOrCreateSlot(agentId: string): AgentRuntimeSlot {
    let slot = slots.get(agentId);
    if (!slot) {
      const persisted = store.getAgent(agentId, false);
      const token = `sk_agent_${randomBytes(18).toString("hex")}`;
      slot = {
        token,
        session: null,
        sessionKey: null,
        activeChannelId: null,
        turnRunning: false,
        status: persisted?.status === "error" ? "error" : "idle",
        activityDetail: null,
        lastError: persisted?.lastError ?? null,
        pendingByChannel: new Map(),
        coalesceTimer: null,
        watchdogTimer: null,
      };
      slots.set(agentId, slot);
      tokens.set(token, { agentId, triggerHops: 0 });
    }
    return slot;
  }

  function setStatus(
    agentId: string,
    slot: AgentRuntimeSlot,
    status: AgentStatus,
    activityDetail: string | null,
    lastError: string | null = null,
  ): void {
    slot.status = status;
    slot.activityDetail = activityDetail;
    slot.lastError = lastError;
    store.updateAgentStatus(agentId, status, lastError);
    eventBus.emit({
      type: "agent:status",
      agentId,
      status,
      activityDetail,
      lastError,
    });
  }

  function clearWatchdog(slot: AgentRuntimeSlot): void {
    if (slot.watchdogTimer) {
      clearTimeout(slot.watchdogTimer);
      slot.watchdogTimer = null;
    }
  }

  function resolveWorkingDir(rawWorkdir: string | null | undefined, fallbackHome: string): string {
    if (rawWorkdir && existsSync(rawWorkdir)) return rawWorkdir;
    if (rawWorkdir) {
      try {
        mkdirSync(rawWorkdir, { recursive: true });
        return rawWorkdir;
      } catch {
        // Fall back to agent home dir if path cannot be created
      }
    }
    mkdirSync(fallbackHome, { recursive: true });
    return fallbackHome;
  }

  function isInternalCliStep(stepKind: StepKind, detail: string): boolean {
    if (stepKind !== "bash") return false;
    return /(?:^|[/"'\s])raftlite(?=["'\s])[\s"']*(read|send|task|overview|status|engine|agent|channel|search|manual)\b/.test(
      detail,
    );
  }

  async function flushNextWake(agentId: string): Promise<void> {
    if (shuttingDown) return;
    const slot = getOrCreateSlot(agentId);
    if (slot.turnRunning) return;

    const firstKey = slot.pendingByChannel.keys().next().value as string | undefined;
    if (!firstKey) {
      if (slot.status !== "error") {
        setStatus(agentId, slot, "idle", null, null);
      }
      return;
    }

    const wake = slot.pendingByChannel.get(firstKey)!;
    slot.pendingByChannel.delete(firstKey);

    const agent = store.getAgent(agentId, false);
    const channel = store.getChannel(wake.channelId);
    if (!agent || !channel) {
      void flushNextWake(agentId);
      return;
    }

    const unseen = store.getUnseenMessagesForAgent(channel.id, agent.id);
    if (unseen.length === 0) {
      void flushNextWake(agentId);
      return;
    }

    slot.turnRunning = true;
    slot.activeChannelId = channel.id;
    tokens.set(slot.token, {
      agentId: agent.id,
      defaultChannelId: channel.id,
      triggerHops: wake.maxHops,
    });

    const agentCli = writeAgentCliWrapper(store.homeDir, cliEntryPath, {
      agentId: agent.id,
      url: serverUrl(),
      token: slot.token,
    });

    setStatus(agent.id, slot, "working", `响应 #${channel.name}…`, null);

    const homePath = agentHomeDir(store.homeDir, agent.handle);
    const cwd = resolveWorkingDir(channel.workdir || agent.workdir, homePath);
    const desiredKey = `${agent.engine}::${agent.model ?? ""}::${cwd}`;

    if (slot.session && slot.sessionKey !== desiredKey) {
      await slot.session.dispose().catch(() => undefined);
      slot.session = null;
      slot.sessionKey = null;
    }

    try {
      let isFreshSession = false;
      if (!slot.session) {
        const rolePrompt = readAgentRole(store.homeDir, agent.handle);
        const systemPrompt = buildAgentSystemPrompt({
          agent,
          rolePrompt,
          agentHomePath: homePath,
          cliPath: agentCli.wrapperPath,
        });

        const opened = await engineHost.openSession(
          {
            engine: agent.engine,
            model: agent.model,
            cwd,
            resumeSessionId: agent.sessionId,
            appendSystemPrompt: systemPrompt,
            env: {
              PATH: agentCli.binDir,
              RAFTLITE_CLI: agentCli.wrapperPath,
              RAFTLITE_AGENT_AUTH_FILE: agentCli.authFilePath,
              RAFTLITE_URL: serverUrl(),
              RAFTLITE_TOKEN: slot.token,
              RAFTLITE_CHANNEL: channel.name,
            },
          },
          {
            onSessionId(sid) {
              store.updateAgentSession(agent.id, sid);
            },
            onActivity(kind, stepKind, detail) {
              if (!slot.turnRunning) return;
              if (kind === "tool" && isInternalCliStep(stepKind, detail)) {
                return;
              }
              setStatus(agent.id, slot, "working", detail, null);
              if (kind === "tool" && slot.activeChannelId) {
                const activeTask = store.findActiveTaskForAgent(slot.activeChannelId, agent.id);
                if (activeTask) {
                  const log = store.appendTaskLog({
                    taskId: activeTask.id,
                    agentId: agent.id,
                    stepKind,
                    detail,
                  });
                  eventBus.emit({ type: "task:log", log });
                }
              }
            },
            onTurnEnded(res) {
              clearWatchdog(slot);
              slot.turnRunning = false;
              if (res.kind === "failed") {
                setStatus(agent.id, slot, "error", null, res.error ?? "执行失败");
              } else if (slot.pendingByChannel.size === 0) {
                setStatus(agent.id, slot, "idle", null, null);
              }
              void flushNextWake(agent.id);
            },
          },
        );
        slot.session = opened;
        slot.sessionKey = desiredKey;
        isFreshSession = !opened.resumed;
      }

      const memoryContent = isFreshSession ? readAgentMemory(store.homeDir, agent.handle, 8192) : "";
      const prompt = buildWakePrompt({
        channelName: channel.name,
        pendingCount: unseen.length,
        isFreshSession,
        memoryContent,
      });

      clearWatchdog(slot);
      slot.watchdogTimer = setTimeout(() => {
        if (slot.turnRunning && slot.session) {
          void slot.session.abort().finally(() => {
            slot.turnRunning = false;
            setStatus(agent.id, slot, "error", null, "回合执行超时已中止");
            void flushNextWake(agent.id);
          });
        }
      }, turnTimeoutMs);

      const delivery = await slot.session.deliver(prompt, randomUUID());
      if (delivery.outcome === "rejected") {
        clearWatchdog(slot);
        slot.turnRunning = false;
        setStatus(agent.id, slot, "error", null, delivery.reason ?? "消息投递被引擎拒绝");
        void flushNextWake(agent.id);
      }
    } catch (err) {
      clearWatchdog(slot);
      slot.turnRunning = false;
      const msg = err instanceof Error ? err.message : String(err);
      setStatus(agent.id, slot, "error", null, msg);
    }
  }

  return {
    enqueueWake(req: WakeRequest): void {
      if (shuttingDown) return;
      const slot = getOrCreateSlot(req.agentId);
      const prev = slot.pendingByChannel.get(req.channelId);
      slot.pendingByChannel.set(req.channelId, {
        channelId: req.channelId,
        maxSeq: Math.max(prev?.maxSeq ?? 0, req.triggerSeq),
        maxHops: Math.max(prev?.maxHops ?? 0, req.triggerHops),
        count: (prev?.count ?? 0) + 1,
      });

      if (slot.turnRunning && slot.session && slot.activeChannelId === req.channelId) {
        const channel = store.getChannel(req.channelId);
        if (channel) {
          tokens.set(slot.token, {
            agentId: req.agentId,
            defaultChannelId: channel.id,
            triggerHops: Math.max(prev?.maxHops ?? 0, req.triggerHops),
          });
          slot.pendingByChannel.delete(req.channelId);
          void slot.session
            .deliver(
              `[raft-lite 实时补充通知] 频道 #${channel.name} 刚刚又有新消息到达。请运行 \`raftlite read --channel "#${channel.name}"\` 查看。`,
              randomUUID(),
            )
            .catch(() => undefined);
        }
        return;
      }

      if (slot.turnRunning) {
        return;
      }

      if (slot.coalesceTimer) clearTimeout(slot.coalesceTimer);
      slot.coalesceTimer = setTimeout(() => {
        slot.coalesceTimer = null;
        void flushNextWake(req.agentId);
      }, coalesceMs);
    },

    resolveAgentToken(token: string): ActiveAgentTokenContext | null {
      return tokens.get(token) ?? null;
    },

    issueStaticAgentToken(agentId: string, triggerHops = 0): string {
      const slot = getOrCreateSlot(agentId);
      tokens.set(slot.token, {
        agentId,
        defaultChannelId: slot.activeChannelId ?? undefined,
        triggerHops,
      });
      return slot.token;
    },

    /**
     * Aborts the currently running turn (if any) and clears pending wakes WITHOUT wiping
     * the agent's persisted `sessionId` or `MEMORY.md`.
     */
    async stopAgentTurn(agentId: string): Promise<boolean> {
      const slot = slots.get(agentId);
      if (!slot) {
        store.updateAgentStatus(agentId, "idle", null);
        return false;
      }
      if (slot.coalesceTimer) {
        clearTimeout(slot.coalesceTimer);
        slot.coalesceTimer = null;
      }
      clearWatchdog(slot);
      slot.pendingByChannel.clear();
      const wasRunning = slot.turnRunning;
      slot.turnRunning = false;
      if (slot.session && wasRunning) {
        await slot.session.abort().catch(() => undefined);
      }
      setStatus(agentId, slot, "idle", null, null);
      return wasRunning;
    },

    async resetAgentSession(agentId: string): Promise<void> {
      const slot = slots.get(agentId);
      if (slot) {
        if (slot.coalesceTimer) clearTimeout(slot.coalesceTimer);
        clearWatchdog(slot);
        slot.pendingByChannel.clear();
        slot.turnRunning = false;
        if (slot.session) {
          await slot.session.dispose().catch(() => undefined);
          slot.session = null;
          slot.sessionKey = null;
        }
        setStatus(agentId, slot, "idle", null, null);
      } else {
        store.updateAgentStatus(agentId, "idle", null);
      }
      store.updateAgentSession(agentId, null);
    },

    getAgentLiveState(agentId: string) {
      const persisted = store.getAgent(agentId, false);
      const slot = slots.get(agentId);
      if (!slot) {
        return {
          status: persisted?.status ?? "idle",
          activityDetail: null,
          lastError: persisted?.lastError ?? null,
        };
      }
      return {
        status: slot.status,
        activityDetail: slot.activityDetail,
        lastError: slot.lastError ?? persisted?.lastError ?? null,
      };
    },

    async shutdown(): Promise<void> {
      shuttingDown = true;
      await Promise.all(
        [...slots.values()].map(async (slot) => {
          if (slot.coalesceTimer) clearTimeout(slot.coalesceTimer);
          clearWatchdog(slot);
          if (slot.session) {
            await slot.session.dispose().catch(() => undefined);
            slot.session = null;
          }
        }),
      );
      slots.clear();
    },
  };
}
