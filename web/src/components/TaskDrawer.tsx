import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentRecord,
  ChannelRecord,
  TaskLogRecord,
  TaskRecord,
  TaskStatus,
} from "../../../src/shared/types.ts";
import { ChevronDownIcon, PlusIcon, taskStatusLabel } from "./Icons.tsx";

interface CompanionBentoProps {
  channel: ChannelRecord;
  agents: AgentRecord[];
  tasks: TaskRecord[];
  focusedTask: TaskRecord | null;
  logs: TaskLogRecord[];
  logsLoading: boolean;
  onSelectTask: (taskId: string) => void;
  onOpenTaskBoard: () => void;
  onOpenNewTask: () => void;
  onOpenEditChannel: () => void;
  onInspectAgentRole: (agentId: string) => void;
  onMentionAgent: (agent: AgentRecord) => void;
  onStopAgent?: (agentId: string) => Promise<void>;
  onUpdateTask: (
    taskId: string,
    patch: { title?: string; status?: TaskStatus; assigneeId?: string | null },
  ) => Promise<void>;
}

const STATUS_OPTIONS: { value: TaskStatus; label: string }[] = [
  { value: "todo", label: "待办" },
  { value: "doing", label: "进行中" },
  { value: "done", label: "已完成" },
];

function getAgentInitial(agent: AgentRecord): string {
  const chars = Array.from((agent.name || agent.handle || "A").trim());
  return (chars[0] ?? "A").toUpperCase();
}

function summarizeAgentNote(agent: AgentRecord): string {
  if (agent.status === "working") {
    return agent.activityDetail ? `$ ${agent.activityDetail.replace(/^\$\s*/, "")}` : "正在思考与调用工具…";
  }
  if (agent.status === "error" && agent.lastError) {
    return agent.lastError;
  }
  if (agent.rolePrompt) {
    const first = agent.rolePrompt
      .split("\n")
      .map((l) => l.replace(/^[-*#\s]+/, "").trim())
      .find((l) => Boolean(l));
    if (first) return first;
  }
  return agent.workdir || "~/.raftlite";
}

function formatLogTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function splitStepDetail(stepKind: string, raw: string): { headline: string; body: string | null } {
  const normalized = raw.trim();
  const lines = normalized.split("\n");
  const first = lines[0]?.trim() ?? "";
  const headline =
    stepKind === "bash" && first && !first.startsWith("$") ? `$ ${first}` : first || stepKind;
  if (lines.length > 1) {
    return { headline, body: lines.slice(1).join("\n").trim() || null };
  }
  if (headline.length > 56) {
    return { headline, body: normalized };
  }
  return { headline, body: null };
}

export function TaskDrawer({
  channel,
  agents,
  tasks,
  focusedTask,
  logs,
  logsLoading,
  onSelectTask,
  onOpenTaskBoard,
  onOpenNewTask,
  onOpenEditChannel,
  onInspectAgentRole,
  onMentionAgent,
  onStopAgent,
  onUpdateTask,
}: CompanionBentoProps) {
  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  // Roster for the Live Pulse strip: channel members first, fallback to all agents
  const pulseAgents = useMemo(() => {
    const members = channel.agentIds
      .map((id) => agentById.get(id))
      .filter((a): a is AgentRecord => Boolean(a));
    if (members.length > 0) return members;
    return agents;
  }, [channel.agentIds, agentById, agents]);

  const [selectedPulseAgentId, setSelectedPulseAgentId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState(focusedTask?.title ?? "");
  const [editingTitle, setEditingTitle] = useState(false);
  const [updatingTask, setUpdatingTask] = useState(false);
  const [expandedLogIds, setExpandedLogIds] = useState<Record<number, boolean>>({});
  const logEndRef = useRef<HTMLDivElement | null>(null);

  // Auto-focus working agent when one becomes active or on channel switch
  useEffect(() => {
    const working = pulseAgents.find((a) => a.status === "working");
    if (working) {
      setSelectedPulseAgentId(working.id);
      return;
    }
    setSelectedPulseAgentId((prev) =>
      prev && pulseAgents.some((a) => a.id === prev) ? prev : pulseAgents[0]?.id ?? null,
    );
  }, [channel.id, pulseAgents]);

  const activePulseAgent = useMemo(() => {
    if (selectedPulseAgentId) {
      const found = pulseAgents.find((a) => a.id === selectedPulseAgentId);
      if (found) return found;
    }
    return pulseAgents.find((a) => a.status === "working") ?? pulseAgents[0] ?? null;
  }, [pulseAgents, selectedPulseAgentId]);

  useEffect(() => {
    setTitleDraft(focusedTask?.title ?? "");
    setEditingTitle(false);
  }, [focusedTask?.id, focusedTask?.title]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [logs.length]);

  const commitTitle = async () => {
    setEditingTitle(false);
    if (!focusedTask) return;
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === focusedTask.title) {
      setTitleDraft(focusedTask.title);
      return;
    }
    setUpdatingTask(true);
    try {
      await onUpdateTask(focusedTask.id, { title: trimmed });
    } finally {
      setUpdatingTask(false);
    }
  };

  const handleStatusChange = async (nextStatus: TaskStatus) => {
    if (!focusedTask || nextStatus === focusedTask.status || updatingTask) return;
    setUpdatingTask(true);
    try {
      await onUpdateTask(focusedTask.id, { status: nextStatus });
    } finally {
      setUpdatingTask(false);
    }
  };

  const handleAssigneeChange = async (nextAssigneeId: string) => {
    if (!focusedTask || updatingTask) return;
    const normalized = nextAssigneeId || null;
    if (normalized === focusedTask.assigneeId) return;
    setUpdatingTask(true);
    try {
      await onUpdateTask(focusedTask.id, { assigneeId: normalized });
    } finally {
      setUpdatingTask(false);
    }
  };

  const memberSet = new Set(channel.agentIds);
  const orderedAgents = [
    ...agents.filter((a) => memberSet.has(a.id)),
    ...agents.filter((a) => !memberSet.has(a.id)),
  ];

  const isDirectChannel = Boolean(channel.isDirect || channel.name === "assistant");

  return (
    <aside className="hidden lg:flex w-[310px] shrink-0 flex-col gap-[14px] min-h-0 select-none">
      {/* =================================================================== */}
      {/* TOP BENTO ISLAND: Active Teammate Live Pulse                        */}
      {/* =================================================================== */}
      <section className="nordic-island px-4 py-3.5 shrink-0">
        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#7C828D] mb-2.5">
          <span>队友实时脉搏 · Live Pulse</span>
          {!isDirectChannel ? (
            <button
              type="button"
              onClick={onOpenEditChannel}
              className="font-mono text-[11px] text-[#7C828D] hover:text-[#1E2024] transition cursor-pointer"
              title="管理本频道协作 Agent 成员"
            >
              #{channel.name} · {channel.agentIds.length}人
            </button>
          ) : (
            <span className="font-mono text-[11px] text-[#7C828D]">#{channel.name}</span>
          )}
        </div>

        {pulseAgents.length === 0 ? (
          <div className="rounded-[14px] bg-[#F7F8FA] border border-[#ECEEF2] p-3 text-xs text-[#7C828D]">
            暂无 Agent 成员，可在主厅切换至「团队成员 & ROLE.md」创建。
          </div>
        ) : (
          <>
            {/* Avatar Ring Strip */}
            <div className="flex items-center gap-1.5 mb-3 overflow-x-auto no-scrollbar py-0.5">
              {pulseAgents.map((ag) => {
                const isSelected = activePulseAgent?.id === ag.id;
                const isWorking = ag.status === "working";
                return (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => setSelectedPulseAgentId(ag.id)}
                    title={`${ag.name} (@${ag.handle}) · ${ag.engine}`}
                    className={`p-[2px] rounded-full border-[1.5px] transition cursor-pointer shrink-0 ${
                      isWorking
                        ? "border-[#1E2024] nordic-working-ring"
                        : isSelected
                          ? "border-[#4A4F59]"
                          : "border-transparent hover:border-[#DDE1E8]"
                    }`}
                  >
                    <span
                      className={`w-[26px] h-[26px] rounded-full flex items-center justify-center text-[11px] font-semibold border ${
                        isSelected
                          ? "bg-[#1E2024] text-[#FFFFFF] border-[#1E2024]"
                          : "bg-[#FFFFFF] text-[#1E2024] border-[#DDE1E8]"
                      }`}
                    >
                      {getAgentInitial(ag)}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Active / Selected Agent Card */}
            {activePulseAgent && (
              <div className="rounded-[14px] bg-[#F7F8FA] border border-[#ECEEF2] p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-[12.5px] text-[#1E2024] truncate">
                      {activePulseAgent.name}{" "}
                      <span className="font-mono font-normal text-[11px] text-[#7C828D]">
                        (@{activePulseAgent.handle} · {activePulseAgent.engine})
                      </span>
                    </div>
                    <div className="text-[11px] text-[#7C828D] font-mono truncate mt-0.5">
                      {activePulseAgent.model || "默认模型"} ·{" "}
                      {activePulseAgent.status === "working"
                        ? "正在执行子进程"
                        : activePulseAgent.status === "error"
                          ? "执行异常"
                          : "空闲待命"}
                    </div>
                  </div>

                  {activePulseAgent.status === "working" && onStopAgent ? (
                    <button
                      type="button"
                      onClick={() => void onStopAgent(activePulseAgent.id)}
                      className="px-2.5 py-1 rounded-full bg-[#F1F3F6] hover:bg-[#E9ECF1] border border-[#ECEEF2] text-[11px] font-medium text-[#1E2024] shrink-0 transition cursor-pointer"
                    >
                      暂停
                    </button>
                  ) : null}
                </div>

                <div
                  className={`px-2.5 py-1.5 rounded-[9px] bg-[#FFFFFF] border border-[#ECEEF2] font-mono text-[11px] truncate ${
                    activePulseAgent.status === "error" ? "text-[#B91C1C]" : "text-[#1E2024]"
                  }`}
                  title={summarizeAgentNote(activePulseAgent)}
                >
                  {summarizeAgentNote(activePulseAgent)}
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => onInspectAgentRole(activePulseAgent.id)}
                    className="px-2.5 py-1 rounded-full bg-[#F1F3F6] hover:bg-[#E9ECF1] border border-[#ECEEF2] text-[11px] font-medium text-[#4A4F59] hover:text-[#1E2024] transition cursor-pointer"
                  >
                    查看 ROLE.md
                  </button>
                  <button
                    type="button"
                    onClick={() => onMentionAgent(activePulseAgent)}
                    className="px-2.5 py-1 rounded-full bg-[#FFFFFF] hover:bg-[#F1F3F6] border border-[#DDE1E8] text-[11px] font-medium text-[#1E2024] transition cursor-pointer"
                  >
                    {activePulseAgent.status === "working" ? "Steer 插话" : "@ 点名协作"}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {/* =================================================================== */}
      {/* BOTTOM BENTO ISLAND: Focused Task OAR Execution Trace               */}
      {/* =================================================================== */}
      <section className="nordic-island px-4 py-3.5 flex-1 flex flex-col min-h-0">
        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#7C828D] mb-2.5 shrink-0">
          <span>聚焦任务轨迹 · OAR Trace</span>
          {!isDirectChannel && (
            <button
              type="button"
              onClick={onOpenTaskBoard}
              className="px-2.5 py-0.5 rounded-full bg-[#F1F3F6] hover:bg-[#E9ECF1] text-[11px] font-medium text-[#4A4F59] hover:text-[#1E2024] transition cursor-pointer"
            >
              全部看板 →
            </button>
          )}
        </div>

        {tasks.length === 0 || !focusedTask ? (
          <div className="flex-1 rounded-[14px] bg-[#F7F8FA] border border-[#ECEEF2] p-4 flex flex-col items-center justify-center text-center gap-2.5 text-xs text-[#7C828D]">
            <div className="leading-relaxed">
              当前频道暂无任务记录。创建任务后，Agent 底层的{" "}
              <span className="font-mono text-[#1E2024]">read / edit / bash</span> 执行轨迹会实时同步在此处。
            </div>
            {!isDirectChannel && (
              <button
                type="button"
                onClick={onOpenNewTask}
                className="px-3 py-1.5 rounded-full bg-[#1E2024] text-[#FFFFFF] text-[11.5px] font-medium hover:opacity-90 transition cursor-pointer"
              >
                + 新建任务
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Task Mini-Tabs */}
            <div className="flex items-center gap-1.5 flex-wrap mb-2.5 shrink-0">
              {tasks.slice(0, 6).map((t) => {
                const active = t.id === focusedTask.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onSelectTask(t.id)}
                    className={`px-2.5 py-0.5 rounded-full font-mono text-[11px] border transition cursor-pointer ${
                      active
                        ? "bg-[#1E2024] text-[#FFFFFF] border-[#1E2024]"
                        : "bg-[#F7F8FA] text-[#7C828D] border-[#ECEEF2] hover:text-[#1E2024] hover:border-[#DDE1E8]"
                    }`}
                    title={`#${t.number} ${t.title}`}
                  >
                    #{t.number}
                  </button>
                );
              })}
              {!isDirectChannel && (
                <button
                  type="button"
                  onClick={onOpenNewTask}
                  title="新建任务"
                  className="w-6 h-6 rounded-full bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] text-[#7C828D] hover:text-[#1E2024] inline-flex items-center justify-center transition cursor-pointer"
                >
                  <PlusIcon className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* Task Summary Box */}
            <div className="rounded-[14px] bg-[#F7F8FA] border border-[#ECEEF2] p-3 space-y-2.5 shrink-0">
              {editingTitle ? (
                <input
                  type="text"
                  value={titleDraft}
                  autoFocus
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void commitTitle()}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void commitTitle();
                    } else if (e.key === "Escape") {
                      setTitleDraft(focusedTask.title);
                      setEditingTitle(false);
                    }
                  }}
                  className="w-full px-2.5 py-1 rounded-[8px] bg-[#FFFFFF] border border-[#1E2024] text-xs font-semibold text-[#1E2024] outline-none"
                />
              ) : (
                <div
                  onClick={() => setEditingTitle(true)}
                  title="点击修改任务标题"
                  className={`text-[12.5px] font-semibold leading-snug cursor-text rounded px-1 -mx-1 py-0.5 hover:bg-[#F1F3F6] transition select-text ${
                    focusedTask.status === "done"
                      ? "line-through text-[#7C828D]"
                      : "text-[#1E2024]"
                  }`}
                >
                  #{focusedTask.number} {focusedTask.title}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 flex-wrap">
                {/* Compact Assignee Selector */}
                <div className="relative max-w-[122px]">
                  <select
                    value={focusedTask.assigneeId ?? ""}
                    disabled={updatingTask}
                    onChange={(e) => void handleAssigneeChange(e.target.value)}
                    className="w-full appearance-none pl-2 pr-5 py-0.5 rounded-full bg-[#FFFFFF] border border-[#ECEEF2] font-mono text-[10.5px] text-[#4A4F59] hover:text-[#1E2024] outline-none cursor-pointer truncate"
                  >
                    <option value="">未指派</option>
                    {orderedAgents.map((ag) => (
                      <option key={ag.id} value={ag.id}>
                        @{ag.handle}
                      </option>
                    ))}
                  </select>
                  <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[#7C828D]">
                    <ChevronDownIcon className="w-2.5 h-2.5" />
                  </span>
                </div>

                {/* 3-State Pill Switcher */}
                <div className="inline-flex bg-[#F1F3F6] p-0.5 rounded-full gap-0.5">
                  {STATUS_OPTIONS.map((opt) => {
                    const active = focusedTask.status === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={updatingTask}
                        onClick={() => void handleStatusChange(opt.value)}
                        className={`px-2 py-0.5 rounded-full text-[10.5px] transition cursor-pointer ${
                          active
                            ? "bg-[#FFFFFF] text-[#1E2024] font-semibold shadow-[0_1px_3px_rgba(15,23,42,0.07)]"
                            : "text-[#7C828D] hover:text-[#1E2024]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Live OAR Steps Scroll */}
            <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 mt-2.5 pr-0.5 select-text">
              {logs.length === 0 ? (
                <div className="rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] px-3 py-3 text-[11.5px] text-[#7C828D] leading-relaxed">
                  {logsLoading
                    ? "正在读取 OAR 执行轨迹…"
                    : `当前状态：${taskStatusLabel(focusedTask.status)}。当 Agent 认领并执行此任务时，底层文件读写与终端输出将实时同步展示。`}
                </div>
              ) : (
                logs.map((log, idx) => {
                  const ag = agentById.get(log.agentId);
                  const isBash = log.stepKind === "bash";
                  const { headline, body } = splitStepDetail(log.stepKind, log.detail);
                  const isExpanded = expandedLogIds[log.id] ?? idx === logs.length - 1;

                  return (
                    <div
                      key={log.id}
                      className="rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] hover:border-[#DDE1E8] px-2.5 py-2 transition"
                    >
                      <div
                        onClick={() => {
                          if (body) {
                            setExpandedLogIds((prev) => ({
                              ...prev,
                              [log.id]: !isExpanded,
                            }));
                          }
                        }}
                        className={`flex items-center justify-between gap-2 ${
                          body ? "cursor-pointer" : ""
                        }`}
                      >
                        <span
                          className={`font-mono text-[9.5px] font-semibold uppercase px-2 py-0.5 rounded-full border shrink-0 ${
                            isBash
                              ? "bg-[#1E2024] text-[#FFFFFF] border-[#1E2024]"
                              : "bg-[#FFFFFF] text-[#1E2024] border-[#DDE1E8]"
                          }`}
                        >
                          {log.stepKind}
                        </span>
                        <span className="font-mono text-[11px] text-[#4A4F59] flex-1 min-w-0 truncate">
                          {headline}
                        </span>
                        <span className="font-mono text-[10px] text-[#A2A8B4] shrink-0">
                          {ag ? `@${ag.handle}` : formatLogTime(log.createdAt)}
                        </span>
                      </div>

                      {body && isExpanded && (
                        <div className="mt-2 px-2.5 py-2 rounded-[9px] bg-[#FFFFFF] border border-[#ECEEF2] font-mono text-[10.5px] text-[#4A4F59] leading-relaxed whitespace-pre-wrap break-all">
                          {body}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
              <div ref={logEndRef} />
            </div>
          </>
        )}
      </section>
    </aside>
  );
}
