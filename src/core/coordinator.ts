import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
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
import { agentHomeDir, ensureCliBinDir, readAgentMemory, readAgentRole } from "./workspace.ts";

interface PendingChannelWake {
  channelId: string;
  maxSeq: number;
  maxHops: number;
  count: number;
}

interface AgentRuntimeSlot {
  token: string;
  session: EngineSession | null;
  sessionKey: string | null; // `${engine}::${model ?? ""}::${cwd}`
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

  const binDir = ensureCliBinDir(store.homeDir, cliEntryPath);
  const cliWrapperPath = join(binDir, "raftlite");

  const slots = new Map<string, AgentRuntimeSlot>();
  const tokens = new Map<string, ActiveAgentTokenContext>();
  let shuttingDown = false;

  function getOrCreateSlot(agentId: string): AgentRuntimeSlot {
    let slot = slots.get(agentId);
    if (!slot) {
      const token = `sk_agent_${randomBytes(18).toString("hex")}`;
      slot = {
        token,
        session: null,
        sessionKey: null,
        activeChannelId: null,
        turnRunning: false,
        status: "idle",
        activityDetail: null,
        lastError: null,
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
    store.updateAgentStatus(agentId, status);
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
    return /\braftlite\s+(read|send|task)\b/.test(detail);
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
          cliPath: cliWrapperPath,
        });

        const opened = await engineHost.openSession(
          {
            engine: agent.engine,
            model: agent.model,
            cwd,
            resumeSessionId: agent.sessionId,
            appendSystemPrompt: systemPrompt,
            env: {
              PATH: binDir,
              RAFTLITE_CLI: cliWrapperPath,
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

      const delivery = await slot.session.deliver(prompt, `wake_${randomUUID().slice(0, 8)}`);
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

      // If agent is currently running a turn on the SAME channel, try steering/queuing live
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
              `steer_${randomUUID().slice(0, 8)}`,
            )
            .catch(() => undefined);
        }
        return;
      }

      if (slot.turnRunning) {
        // Queued for another channel; will flush automatically when current turn ends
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
      }
      store.updateAgentSession(agentId, null);
      store.updateAgentStatus(agentId, "idle");
    },

    getAgentLiveState(agentId: string) {
      const slot = slots.get(agentId);
      if (!slot) {
        const ag = store.getAgent(agentId, false);
        return { status: ag?.status ?? "idle", activityDetail: null, lastError: null };
      }
      return {
        status: slot.status,
        activityDetail: slot.activityDetail,
        lastError: slot.lastError,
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
