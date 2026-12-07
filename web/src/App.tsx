import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, subscribeRealtimeEvents } from "./api.ts";
import type {
  AgentRecord,
  ChannelRecord,
  EngineInfo,
  MessageRecord,
  RealtimeEvent,
  TaskLogRecord,
  TaskRecord,
  TaskStatus,
} from "../../src/shared/types.ts";
import { AgentsView } from "./components/AgentsView.tsx";
import { ChannelFormView } from "./components/ChannelFormView.tsx";
import { ChannelView } from "./components/ChannelView.tsx";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { EnginesView } from "./components/EnginesView.tsx";
import { CloseIcon } from "./components/Icons.tsx";
import { OnboardingView } from "./components/OnboardingView.tsx";
import { type ActiveNav, type SettingsTab, Sidebar } from "./components/Sidebar.tsx";

function upsertByKey<T>(
  list: T[],
  item: T,
  getKey: (x: T) => string | number,
  compare?: (a: T, b: T) => number,
): T[] {
  const key = getKey(item);
  const idx = list.findIndex((x) => getKey(x) === key);
  const next = idx >= 0 ? list.map((x, i) => (i === idx ? item : x)) : [...list, item];
  return compare ? [...next].sort(compare) : next;
}

export function App() {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [channels, setChannels] = useState<ChannelRecord[]>([]);
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [engines, setEngines] = useState<EngineInfo[]>([]);

  const [messagesByChannel, setMessagesByChannel] = useState<Record<string, MessageRecord[]>>({});
  const [tasksByChannel, setTasksByChannel] = useState<Record<string, TaskRecord[]>>({});
  const [logsByTask, setLogsByTask] = useState<Record<string, TaskLogRecord[]>>({});
  const [taskLogsLoadingId, setTaskLogsLoadingId] = useState<string | null>(null);

  const [activeNav, setActiveNav] = useState<ActiveNav>({ kind: "onboarding" });
  const [lastChannelId, setLastChannelId] = useState<string | null>(null);
  const [initialAgentEngineId, setInitialAgentEngineId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [sseConnected, setSseConnected] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const activeNavRef = useRef(activeNav);
  activeNavRef.current = activeNav;

  useEffect(() => {
    if (activeNav.kind === "channel" || activeNav.kind === "edit-channel") {
      setLastChannelId(activeNav.channelId);
    }
  }, [activeNav]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const upsertMessageState = useCallback((msg: MessageRecord) => {
    setMessagesByChannel((prev) => {
      const current = prev[msg.channelId] ?? [];
      return {
        ...prev,
        [msg.channelId]: upsertByKey(
          current,
          msg,
          (m) => m.seq,
          (a, b) => a.seq - b.seq,
        ),
      };
    });

    if (msg.task) {
      const task = msg.task;
      setTasksByChannel((prev) => {
        const current = prev[task.channelId] ?? [];
        return {
          ...prev,
          [task.channelId]: upsertByKey(
            current,
            task,
            (t) => t.id,
            (a, b) => b.number - a.number,
          ),
        };
      });
    }
  }, []);

  const upsertTaskState = useCallback((task: TaskRecord) => {
    setTasksByChannel((prev) => {
      const current = prev[task.channelId] ?? [];
      return {
        ...prev,
        [task.channelId]: upsertByKey(
          current,
          task,
          (t) => t.id,
          (a, b) => b.number - a.number,
        ),
      };
    });

    if (task.sourceSeq !== null) {
      setMessagesByChannel((prev) => {
        const list = prev[task.channelId];
        if (!list) return prev;
        let touched = false;
        const updated = list.map((m) => {
          if (m.seq === task.sourceSeq || m.taskId === task.id) {
            touched = true;
            return { ...m, taskId: task.id, task };
          }
          return m;
        });
        return touched ? { ...prev, [task.channelId]: updated } : prev;
      });
    }
  }, []);

  const upsertAgentState = useCallback((incoming: AgentRecord) => {
    setAgents((prev) => {
      const existing = prev.find((a) => a.id === incoming.id);
      const merged: AgentRecord = existing
        ? {
            ...existing,
            ...incoming,
            rolePrompt: incoming.rolePrompt ?? existing.rolePrompt,
            memoryPreview: incoming.memoryPreview ?? existing.memoryPreview,
            activityDetail:
              incoming.activityDetail !== undefined
                ? incoming.activityDetail
                : existing.activityDetail,
            lastError:
              incoming.lastError !== undefined ? incoming.lastError : existing.lastError,
          }
        : incoming;
      return upsertByKey(
        prev,
        merged,
        (a) => a.id,
        (a, b) => a.createdAt - b.createdAt,
      );
    });
  }, []);

  const upsertChannelState = useCallback((channel: ChannelRecord) => {
    setChannels((prev) =>
      upsertByKey(
        prev,
        channel,
        (c) => c.id,
        (a, b) => a.createdAt - b.createdAt,
      ),
    );
  }, []);

  const resyncWorkspace = useCallback(async () => {
    try {
      const data = await api.bootstrap();
      setChannels(data.channels);
      setAgents(data.agents);
      setEngines(data.engines);
      const cur = activeNavRef.current;
      if (cur.kind === "channel") {
        const [msgs, tks] = await Promise.all([
          api.listMessages(cur.channelId, 100),
          api.listTasks(cur.channelId),
        ]);
        setMessagesByChannel((prev) => ({
          ...prev,
          [cur.channelId]: [...msgs].sort((a, b) => a.seq - b.seq),
        }));
        setTasksByChannel((prev) => ({
          ...prev,
          [cur.channelId]: [...tks].sort((a, b) => b.number - a.number),
        }));
      }
    } catch {
      // Ignore transient resync failures
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      try {
        const data = await api.bootstrap();
        if (cancelled) return;
        setChannels(data.channels);
        setAgents(data.agents);
        setEngines(data.engines);

        const hasAssistant = data.agents.some((a) => a.isAssistant);
        const targetAssistantChannel =
          data.assistantChannelId ??
          data.channels.find((c) => c.isDirect || c.name === "assistant")?.id ??
          null;

        if (!hasAssistant) {
          setActiveNav({ kind: "onboarding" });
        } else if (targetAssistantChannel) {
          setLastChannelId(targetAssistantChannel);
          setActiveNav({ kind: "channel", channelId: targetAssistantChannel });
        } else if (data.channels.length > 0) {
          setLastChannelId(data.channels[0]!.id);
          setActiveNav({ kind: "channel", channelId: data.channels[0]!.id });
        } else {
          setActiveNav({ kind: "onboarding" });
        }
      } catch (err) {
        if (!cancelled) {
          setGlobalError(err instanceof Error ? err.message : "无法连接到本地服务");
        }
      } finally {
        if (!cancelled) {
          setBootstrapping(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (activeNav.kind !== "channel") return;
    const channelId = activeNav.channelId;
    let cancelled = false;

    (async () => {
      try {
        const [msgs, tks] = await Promise.all([
          api.listMessages(channelId, 100),
          api.listTasks(channelId),
        ]);
        if (cancelled) return;
        setMessagesByChannel((prev) => ({
          ...prev,
          [channelId]: [...msgs].sort((a, b) => a.seq - b.seq),
        }));
        setTasksByChannel((prev) => ({
          ...prev,
          [channelId]: [...tks].sort((a, b) => b.number - a.number),
        }));
      } catch (err) {
        if (!cancelled) {
          setGlobalError(err instanceof Error ? err.message : "加载频道失败");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeNav]);

  useEffect(() => {
    if (!selectedTaskId) return;
    const taskId = selectedTaskId;
    let cancelled = false;
    setTaskLogsLoadingId(taskId);

    api
      .listTaskLogs(taskId)
      .then((logs) => {
        if (cancelled) return;
        setLogsByTask((prev) => {
          const existing = prev[taskId] ?? [];
          let merged = [...existing];
          for (const log of logs) {
            merged = upsertByKey(merged, log, (l) => l.id, (a, b) => a.id - b.id);
          }
          return { ...prev, [taskId]: merged };
        });
      })
      .catch(() => {
        // Silent fallback
      })
      .finally(() => {
        if (!cancelled) {
          setTaskLogsLoadingId((cur) => (cur === taskId ? null : cur));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedTaskId]);

  useEffect(() => {
    const handleEvent = (ev: RealtimeEvent) => {
      switch (ev.type) {
        case "sync:required": {
          void resyncWorkspace();
          break;
        }
        case "message:created": {
          upsertMessageState(ev.message);
          break;
        }
        case "task:upserted": {
          upsertTaskState(ev.task);
          break;
        }
        case "task:log": {
          const log = ev.log;
          setLogsByTask((prev) => {
            const current = prev[log.taskId] ?? [];
            return {
              ...prev,
              [log.taskId]: upsertByKey(
                current,
                log,
                (l) => l.id,
                (a, b) => a.id - b.id,
              ),
            };
          });
          break;
        }
        case "agent:status": {
          setAgents((prev) =>
            prev.map((ag) =>
              ag.id === ev.agentId
                ? {
                    ...ag,
                    status: ev.status,
                    activityDetail: ev.activityDetail,
                    lastError: ev.lastError,
                  }
                : ag,
            ),
          );
          break;
        }
        case "channel:upserted": {
          upsertChannelState(ev.channel);
          break;
        }
        case "channel:deleted": {
          setChannels((prev) => {
            const remaining = prev.filter((c) => c.id !== ev.channelId);
            const cur = activeNavRef.current;
            if (
              (cur.kind === "channel" || cur.kind === "edit-channel") &&
              cur.channelId === ev.channelId
            ) {
              setSelectedTaskId(null);
              setActiveNav(
                remaining[0]
                  ? { kind: "channel", channelId: remaining[0].id }
                  : { kind: "onboarding" },
              );
            }
            return remaining;
          });
          break;
        }
        case "agent:upserted": {
          upsertAgentState(ev.agent);
          break;
        }
        case "agent:deleted": {
          setAgents((prev) => {
            const remaining = prev.filter((a) => a.id !== ev.agentId);
            const cur = activeNavRef.current;
            if (cur.kind === "settings" && cur.tab === "agents" && cur.agentId === ev.agentId) {
              const nextWorker = remaining.find((a) => !a.isAssistant);
              setActiveNav({ kind: "settings", tab: "agents", agentId: nextWorker?.id ?? null });
            }
            return remaining;
          });
          setChannels((prev) =>
            prev.map((ch) => ({
              ...ch,
              agentIds: ch.agentIds.filter((id) => id !== ev.agentId),
            })),
          );
          break;
        }
      }
    };

    return subscribeRealtimeEvents(handleEvent, setSseConnected);
  }, [resyncWorkspace, upsertAgentState, upsertChannelState, upsertMessageState, upsertTaskState]);

  const openTaskCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const ch of channels) {
      const loaded = tasksByChannel[ch.id];
      if (loaded) {
        counts[ch.id] = loaded.filter((t) => t.status !== "done").length;
      } else {
        counts[ch.id] = ch.openTaskCount ?? 0;
      }
    }
    return counts;
  }, [channels, tasksByChannel]);

  const assistantAgent = agents.find((a) => a.isAssistant) ?? null;
  const assistantChannel =
    channels.find((c) => c.isDirect || c.name === "assistant") ?? null;

  const fallbackChannel = useMemo(() => {
    if (lastChannelId) {
      const found = channels.find((c) => c.id === lastChannelId);
      if (found) return found;
    }
    return assistantChannel ?? channels[0] ?? null;
  }, [lastChannelId, channels, assistantChannel]);

  const defaultWorkdirHint = useMemo(() => {
    if (activeNav.kind === "channel") {
      const ch = channels.find((c) => c.id === activeNav.channelId);
      if (ch?.workdir) return ch.workdir;
    }
    if (fallbackChannel?.workdir && !fallbackChannel.isDirect) {
      return fallbackChannel.workdir;
    }
    return channels.find((c) => !c.isDirect && c.workdir)?.workdir ?? "";
  }, [activeNav, channels, fallbackChannel]);

  const handleRefreshEngines = async () => {
    try {
      const fresh = await api.listEngines(true);
      setEngines(fresh);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "扫描引擎失败");
    }
  };

  const handleRefreshAgents = async () => {
    try {
      const data = await api.bootstrap();
      setAgents(data.agents);
      setChannels(data.channels);
      setEngines(data.engines);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "刷新失败");
    }
  };

  const handleSaveAgent = async (
    mode: "create" | "edit",
    agentId: string | null,
    payload: {
      name: string;
      handle?: string;
      engine: string;
      model: string | null;
      workdir: string;
      rolePrompt: string;
    },
  ): Promise<AgentRecord> => {
    const saved =
      mode === "edit" && agentId
        ? await api.updateAgent(agentId, {
            name: payload.name,
            engine: payload.engine,
            model: payload.model,
            workdir: payload.workdir,
            rolePrompt: payload.rolePrompt,
          })
        : await api.createAgent({
            name: payload.name,
            handle: payload.handle,
            engine: payload.engine,
            model: payload.model,
            workdir: payload.workdir,
            rolePrompt: payload.rolePrompt,
          });

    upsertAgentState(saved);
    return saved;
  };

  const handleStopAgent = async (agentId: string) => {
    try {
      const updated = await api.stopAgent(agentId);
      if (updated) {
        upsertAgentState(updated);
      } else {
        setAgents((prev) =>
          prev.map((a) =>
            a.id === agentId ? { ...a, status: "idle", activityDetail: null } : a,
          ),
        );
      }
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "停止失败");
    }
  };

  const handleResetAgentSession = async (agentId: string) => {
    const updated = await api.resetAgentSession(agentId);
    if (updated) {
      upsertAgentState(updated);
    } else {
      setAgents((prev) =>
        prev.map((a) =>
          a.id === agentId ? { ...a, sessionId: null, status: "idle", activityDetail: null } : a,
        ),
      );
    }
  };

  const handleDeleteAgent = async (agentId: string) => {
    await api.deleteAgent(agentId);
    const remaining = agents.filter((a) => a.id !== agentId);
    setAgents(remaining);
    setChannels((prev) =>
      prev.map((ch) => ({
        ...ch,
        agentIds: ch.agentIds.filter((id) => id !== agentId),
      })),
    );
    const nextWorker = remaining.find((a) => !a.isAssistant);
    setActiveNav({ kind: "settings", tab: "agents", agentId: nextWorker?.id ?? null });
  };

  const handleCreateChannel = async (payload: {
    name: string;
    workdir: string | null;
    agentIds: string[];
  }) => {
    const created = await api.createChannel(payload);
    upsertChannelState(created);
    setTasksByChannel((prev) => ({ ...prev, [created.id]: prev[created.id] ?? [] }));
    setMessagesByChannel((prev) => ({ ...prev, [created.id]: prev[created.id] ?? [] }));
    setSelectedTaskId(null);
    setActiveNav({ kind: "channel", channelId: created.id });
  };

  const handleUpdateChannel = async (
    channelId: string,
    payload: {
      name: string;
      workdir: string | null;
      agentIds: string[];
    },
  ) => {
    const updated = await api.updateChannel(channelId, payload);
    upsertChannelState(updated);
    setActiveNav({ kind: "channel", channelId: updated.id });
  };

  const handleDeleteChannel = async (channelId: string) => {
    await api.deleteChannel(channelId);
    const remaining = channels.filter((c) => c.id !== channelId);
    setChannels(remaining);
    setSelectedTaskId(null);
    setActiveNav(
      remaining[0]
        ? { kind: "channel", channelId: remaining[0].id }
        : { kind: "onboarding" },
    );
  };

  const handleSendMessage = async (channelId: string, content: string, taskId?: string) => {
    try {
      const msg = await api.sendMessage(channelId, { content, taskId });
      upsertMessageState(msg);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "发送失败");
      throw err;
    }
  };

  const handleCreateTask = async (
    channelId: string,
    input: {
      title: string;
      assigneeId: string | null;
      sourceSeq: number | null;
      status: TaskStatus;
      announceContent?: string | null;
    },
  ): Promise<TaskRecord> => {
    try {
      const created = await api.createTask(channelId, {
        title: input.title,
        assigneeId: input.assigneeId,
        sourceSeq: input.sourceSeq,
        status: input.status,
      });
      upsertTaskState(created);

      if (input.announceContent) {
        const msg = await api.sendMessage(channelId, {
          content: input.announceContent,
          taskId: created.id,
        });
        upsertMessageState(msg);
      }

      return created;
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "创建任务失败");
      throw err;
    }
  };

  const handleUpdateTask = async (
    taskId: string,
    patch: { title?: string; status?: TaskStatus; assigneeId?: string | null },
  ) => {
    try {
      const updated = await api.updateTask(taskId, patch);
      upsertTaskState(updated);
    } catch (err) {
      setGlobalError(err instanceof Error ? err.message : "更新任务失败");
    }
  };

  const switchSettingsTab = (tab: SettingsTab) => {
    const firstWorker = agents.find((a) => !a.isAssistant);
    setInitialAgentEngineId(null);
    setActiveNav({
      kind: "settings",
      tab,
      agentId: tab === "agents" ? firstWorker?.id ?? null : undefined,
    });
  };

  const renderSettingsPane = (tab: SettingsTab, agentId?: string | null) => {
    const readyEngineCount = engines.filter((e) => e.available && e.authenticated).length;

    return (
      <main className="flex-1 minimal-surface flex flex-col min-w-0 min-h-0 overflow-hidden">
        <header className="h-[48px] shrink-0 px-6 border-b border-[#ECEDF0] flex items-center justify-between gap-4">
          <div className="flex items-center gap-5">
            <span className="font-semibold text-[14.5px] text-[#18191B]">设置</span>

            <nav className="flex items-center gap-1 text-xs">
              {(
                [
                  { id: "agents", label: "团队成员" },
                  { id: "engines", label: "本地引擎" },
                  { id: "assistant", label: "主助手" },
                  { id: "system", label: "系统信息" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => switchSettingsTab(item.id)}
                  className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                    tab === item.id
                      ? "bg-[#EFF1F5] text-[#18191B] font-medium"
                      : "text-[#8A8F98] hover:text-[#18191B]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </nav>
          </div>
        </header>

        {tab === "agents" && (
          <AgentsView
            agents={agents}
            engines={engines}
            selectedAgentId={agentId ?? null}
            initialEngineId={initialAgentEngineId}
            defaultWorkdirHint={defaultWorkdirHint}
            onSelectAgent={(nextId) => {
              setInitialAgentEngineId(null);
              setActiveNav({ kind: "settings", tab: "agents", agentId: nextId });
            }}
            onSaveAgent={handleSaveAgent}
            onStopAgent={handleStopAgent}
            onResetSession={handleResetAgentSession}
            onDeleteAgent={handleDeleteAgent}
            onRefreshAgents={handleRefreshAgents}
          />
        )}

        {tab === "engines" && (
          <EnginesView
            engines={engines}
            onRefresh={handleRefreshEngines}
            onCreateAgentWithEngine={(engineId) => {
              setInitialAgentEngineId(engineId);
              setActiveNav({ kind: "settings", tab: "agents", agentId: null });
            }}
          />
        )}

        {tab === "assistant" && (
          <OnboardingView
            embedded
            engines={engines}
            existingAssistant={assistantAgent}
            onSetupAssistant={async (input) => {
              const res = await api.setupAssistant(input);
              upsertAgentState(res.assistant);
              upsertChannelState(res.channel);
              if (res.engines) setEngines(res.engines);
            }}
            onRefreshEngines={async () => {
              const list = await api.listEngines(true);
              setEngines(list);
              return list;
            }}
          />
        )}

        {tab === "system" && (
          <div className="flex-1 min-h-0 overflow-y-auto px-7 py-6 max-w-xl text-xs">
            <div className="divide-y divide-[#ECEDF0] border-t border-b border-[#ECEDF0]">
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-[#8A8F98]">监听范围</span>
                <span className="font-mono text-[#18191B]">127.0.0.1（仅限本机访问）</span>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-[#8A8F98]">本地数据目录</span>
                <span className="font-mono text-[#18191B]">~/.raftlite</span>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-[#8A8F98]">实时事件流</span>
                <span className="text-[#18191B]">{sseConnected ? "已连接" : "重连中"}</span>
              </div>
              <div className="py-3.5 flex items-center justify-between gap-4">
                <span className="text-[#8A8F98]">已就绪引擎</span>
                <span className="font-mono text-[#18191B]">
                  {readyEngineCount} / {engines.length}
                </span>
              </div>
            </div>
          </div>
        )}
      </main>
    );
  };

  const renderMainPane = () => {
    if (bootstrapping) {
      return <main className="flex-1 minimal-surface" />;
    }

    if (activeNav.kind === "settings") {
      return renderSettingsPane(activeNav.tab, activeNav.agentId);
    }

    if (activeNav.kind === "new-channel") {
      return (
        <ChannelFormView
          mode="create"
          agents={agents}
          onSave={handleCreateChannel}
          onCancel={() => {
            if (fallbackChannel) {
              setActiveNav({ kind: "channel", channelId: fallbackChannel.id });
            } else {
              setActiveNav({ kind: "onboarding" });
            }
          }}
          onGoCreateAgent={() => {
            setInitialAgentEngineId(null);
            setActiveNav({ kind: "settings", tab: "agents", agentId: null });
          }}
        />
      );
    }

    if (activeNav.kind === "edit-channel") {
      const ch = channels.find((c) => c.id === activeNav.channelId);
      if (ch) {
        return (
          <ChannelFormView
            mode="edit"
            channel={ch}
            agents={agents}
            onSave={(payload) => handleUpdateChannel(ch.id, payload)}
            onCancel={() => setActiveNav({ kind: "channel", channelId: ch.id })}
            onDelete={() => handleDeleteChannel(ch.id)}
            onGoCreateAgent={() => {
              setInitialAgentEngineId(null);
              setActiveNav({ kind: "settings", tab: "agents", agentId: null });
            }}
          />
        );
      }
    }

    if (activeNav.kind === "channel") {
      const ch = channels.find((c) => c.id === activeNav.channelId);
      if (ch) {
        return (
          <ChannelView
            channel={ch}
            channels={channels}
            agents={agents}
            engines={engines}
            messages={messagesByChannel[ch.id] ?? []}
            tasks={tasksByChannel[ch.id] ?? []}
            selectedTaskId={selectedTaskId}
            taskLogs={selectedTaskId ? logsByTask[selectedTaskId] ?? [] : []}
            taskLogsLoading={selectedTaskId !== null && taskLogsLoadingId === selectedTaskId}
            onOpenEditChannel={() => setActiveNav({ kind: "edit-channel", channelId: ch.id })}
            onJumpChannel={(targetChannelId) => {
              setSelectedTaskId(null);
              setActiveNav({ kind: "channel", channelId: targetChannelId });
            }}
            onOpenAgentSettings={(agentId) => {
              setInitialAgentEngineId(null);
              setActiveNav({ kind: "settings", tab: "agents", agentId: agentId ?? null });
            }}
            onStopAgent={handleStopAgent}
            onResetAgentSession={handleResetAgentSession}
            onSelectTask={setSelectedTaskId}
            onSendMessage={(content, taskId) => handleSendMessage(ch.id, content, taskId)}
            onCreateTask={(input) => handleCreateTask(ch.id, input)}
            onUpdateTask={handleUpdateTask}
          />
        );
      }
    }

    return (
      <OnboardingView
        engines={engines}
        existingAssistant={assistantAgent}
        onCancel={
          assistantChannel
            ? () => setActiveNav({ kind: "channel", channelId: assistantChannel.id })
            : undefined
        }
        onSetupAssistant={async (input) => {
          const res = await api.setupAssistant(input);
          upsertAgentState(res.assistant);
          upsertChannelState(res.channel);
          if (res.engines) setEngines(res.engines);
          setActiveNav({ kind: "channel", channelId: res.channel.id });
        }}
        onRefreshEngines={async () => {
          const list = await api.listEngines(true);
          setEngines(list);
          return list;
        }}
      />
    );
  };

  const showSidebar = Boolean(assistantAgent) && activeNav.kind !== "onboarding";

  return (
    <div className="h-screen w-screen overflow-hidden flex items-stretch bg-[#FFFFFF] text-[#18181A] relative">
      {globalError && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 px-3.5 py-2 rounded-xl bg-[#FFFFFF] border border-[#ECEDF0] shadow-[0_8px_24px_rgba(15,23,42,0.08)] flex items-center gap-3 text-xs max-w-md">
          <span className="text-[#B91C1C] truncate">{globalError}</span>
          <button
            type="button"
            onClick={() => setGlobalError(null)}
            className="p-0.5 text-[#8A8F98] hover:text-[#18191B] cursor-pointer shrink-0"
          >
            <CloseIcon className="w-3 h-3" />
          </button>
        </div>
      )}

      {showSidebar && (
        <Sidebar
          channels={channels}
          agents={agents}
          assistantChannelId={assistantChannel?.id ?? null}
          openTaskCounts={openTaskCounts}
          activeNav={activeNav}
          onSelectChannel={(channelId) => {
            setSelectedTaskId(null);
            setActiveNav({ kind: "channel", channelId });
          }}
          onNewChannel={() => {
            setSelectedTaskId(null);
            setActiveNav({ kind: "new-channel" });
          }}
          onOpenSettings={() => {
            if (activeNav.kind !== "settings") {
              switchSettingsTab("agents");
            }
          }}
          onOpenSearch={() => setPaletteOpen(true)}
        />
      )}

      <div className="flex-1 flex min-w-0 min-h-0">{renderMainPane()}</div>

      <CommandPalette
        open={paletteOpen}
        channels={channels}
        agents={agents}
        onClose={() => setPaletteOpen(false)}
        onJumpChannel={(channelId, taskId) => {
          setSelectedTaskId(taskId ?? null);
          setActiveNav({ kind: "channel", channelId });
        }}
        onJumpAgent={(agentId) => {
          setInitialAgentEngineId(null);
          setActiveNav({ kind: "settings", tab: "agents", agentId });
        }}
        onJumpSettings={() => switchSettingsTab("engines")}
      />
    </div>
  );
}
