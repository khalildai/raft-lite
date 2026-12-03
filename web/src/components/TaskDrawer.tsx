import { useEffect, useRef, useState } from "react";
import type {
  AgentRecord,
  ChannelRecord,
  TaskLogRecord,
  TaskRecord,
  TaskStatus,
} from "../../../src/shared/types.ts";
import { ChevronDownIcon, CloseIcon, TaskStatusIcon, taskStatusLabel } from "./Icons.tsx";

interface TaskDrawerProps {
  task: TaskRecord;
  channel: ChannelRecord;
  agents: AgentRecord[];
  logs: TaskLogRecord[];
  logsLoading: boolean;
  onClose: () => void;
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

export function TaskDrawer({
  task,
  channel,
  agents,
  logs,
  logsLoading,
  onClose,
  onUpdateTask,
}: TaskDrawerProps) {
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [editingTitle, setEditingTitle] = useState(false);
  const [updating, setUpdating] = useState(false);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setTitleDraft(task.title);
    setEditingTitle(false);
  }, [task.id, task.title]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [logs.length]);

  const commitTitle = async () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === task.title) {
      setTitleDraft(task.title);
      return;
    }
    setUpdating(true);
    try {
      await onUpdateTask(task.id, { title: trimmed });
    } finally {
      setUpdating(false);
    }
  };

  const handleStatusChange = async (nextStatus: TaskStatus) => {
    if (nextStatus === task.status || updating) return;
    setUpdating(true);
    try {
      await onUpdateTask(task.id, { status: nextStatus });
    } finally {
      setUpdating(false);
    }
  };

  const handleAssigneeChange = async (nextAssigneeId: string) => {
    const normalized = nextAssigneeId || null;
    if (normalized === task.assigneeId || updating) return;
    setUpdating(true);
    try {
      await onUpdateTask(task.id, { assigneeId: normalized });
    } finally {
      setUpdating(false);
    }
  };

  // Prioritize channel member agents in dropdown, followed by other agents
  const memberSet = new Set(channel.agentIds);
  const orderedAgents = [
    ...agents.filter((a) => memberSet.has(a.id)),
    ...agents.filter((a) => !memberSet.has(a.id)),
  ];

  const agentById = new Map(agents.map((a) => [a.id, a]));

  return (
    <aside className="w-[312px] shrink-0 bg-[#FAFAFA] border-l border-[#E5E5E7] flex flex-col text-xs">
      {/* Header */}
      <div className="h-[48px] shrink-0 px-4 border-b border-[#E5E5E7] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <TaskStatusIcon status={task.status} />
          <span className="font-mono text-[#787880] truncate">#{task.number} 任务详情</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {task.status !== "done" ? (
            <button
              type="button"
              disabled={updating}
              onClick={() =>
                handleStatusChange(task.status === "todo" ? "doing" : "done")
              }
              className="px-2 py-1 rounded border border-[#E5E5E7] bg-[#FFFFFF] text-[#141416] font-medium hover:bg-[#F4F4F5] disabled:opacity-50 transition cursor-pointer"
            >
              {task.status === "todo" ? "开始执行" : "标记完成"}
            </button>
          ) : (
            <button
              type="button"
              disabled={updating}
              onClick={() => handleStatusChange("doing")}
              className="px-2 py-1 rounded border border-[#E5E5E7] bg-[#FFFFFF] text-[#787880] hover:text-[#141416] hover:bg-[#F4F4F5] disabled:opacity-50 transition cursor-pointer"
            >
              重新打开
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="收起侧栏"
            className="p-1.5 rounded text-[#787880] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
          >
            <CloseIcon />
          </button>
        </div>
      </div>

      {/* Drawer Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* Title & Metadata */}
        <div className="space-y-3.5">
          {editingTitle ? (
            <input
              type="text"
              value={titleDraft}
              autoFocus
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitTitle();
                } else if (e.key === "Escape") {
                  setTitleDraft(task.title);
                  setEditingTitle(false);
                }
              }}
              className="w-full px-2.5 py-1.5 rounded bg-[#FFFFFF] border border-[#141416] text-sm font-medium text-[#141416] outline-none"
            />
          ) : (
            <h3
              onClick={() => setEditingTitle(true)}
              title="点击修改任务标题"
              className={`text-sm font-medium leading-snug cursor-text rounded px-1 -mx-1 py-0.5 hover:bg-[#F4F4F5] transition ${
                task.status === "done" ? "line-through text-[#787880]" : "text-[#141416]"
              }`}
            >
              {task.title}
            </h3>
          )}

          <div className="space-y-2.5 pt-1">
            {/* Status Switcher */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#787880]">状态</span>
              <div className="inline-flex rounded-md border border-[#E5E5E7] bg-[#FFFFFF] p-0.5">
                {STATUS_OPTIONS.map((opt) => {
                  const active = task.status === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={updating}
                      onClick={() => handleStatusChange(opt.value)}
                      className={`px-2 py-0.5 rounded text-[11px] transition cursor-pointer ${
                        active
                          ? "bg-[#141416] text-[#FFFFFF] font-medium"
                          : "text-[#787880] hover:text-[#141416]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Assignee Selector */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#787880] shrink-0">负责人</span>
              <div className="relative min-w-[156px]">
                <select
                  value={task.assigneeId ?? ""}
                  disabled={updating}
                  onChange={(e) => handleAssigneeChange(e.target.value)}
                  className="w-full appearance-none pl-2.5 pr-6 py-1 rounded border border-[#E5E5E7] bg-[#FFFFFF] font-mono text-[11px] text-[#141416] outline-none focus:border-[#141416] cursor-pointer"
                >
                  <option value="">未指派</option>
                  {orderedAgents.map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      @{ag.handle} · {ag.name} ({ag.engine})
                    </option>
                  ))}
                </select>
                <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[#787880]">
                  <ChevronDownIcon className="w-3 h-3" />
                </span>
              </div>
            </div>

            {/* Channel */}
            <div className="flex items-center justify-between text-[#787880]">
              <span>所属频道</span>
              <span className="font-mono text-[#141416]">#{channel.name}</span>
            </div>

            {task.sourceSeq !== null && (
              <div className="flex items-center justify-between text-[#787880]">
                <span>来源消息</span>
                <span className="font-mono">seq #{task.sourceSeq}</span>
              </div>
            )}
          </div>
        </div>

        {/* Live Execution Logs */}
        <div className="pt-3 border-t border-[#E5E5E7] space-y-2">
          <div className="text-[11px] text-[#787880] flex items-center justify-between">
            <span>执行记录 (OAR 采集)</span>
            <span className="font-mono">
              {logsLoading ? "加载中…" : `${logs.length} steps`}
            </span>
          </div>

          <div className="p-3 rounded-lg bg-[#FFFFFF] border border-[#E5E5E7] font-mono text-[11px] space-y-1.5 leading-relaxed text-[#787880] max-h-[380px] overflow-y-auto">
            {logs.length === 0 ? (
              <div className="text-[#787880] py-2">
                {logsLoading
                  ? "正在读取执行记录…"
                  : `当前状态：${taskStatusLabel(task.status)}。当 Agent 认领并执行此任务时，文件读写与命令输出将实时同步在此处。`}
              </div>
            ) : (
              logs.map((log) => {
                const ag = agentById.get(log.agentId);
                const isBash = log.stepKind === "bash";
                return (
                  <div
                    key={log.id}
                    className={`break-words ${
                      isBash ? "pt-1.5 border-t border-[#E5E5E7]/70 first:pt-0 first:border-t-0" : ""
                    }`}
                  >
                    <div className="flex items-baseline gap-2">
                      <span className="text-[#141416] font-medium shrink-0 w-9">
                        {log.stepKind}
                      </span>
                      <span className="text-[#52525B] flex-1 whitespace-pre-wrap break-all">
                        {isBash && !log.detail.trim().startsWith("$")
                          ? `$ ${log.detail}`
                          : log.detail}
                      </span>
                    </div>
                    {ag && logs.some((l) => l.agentId !== log.agentId) && (
                      <div className="pl-11 text-[10px] text-[#787880]">@{ag.handle}</div>
                    )}
                  </div>
                );
              })
            )}
            <div ref={logEndRef} />
          </div>
        </div>
      </div>
    </aside>
  );
}
