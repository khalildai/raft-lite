import { useEffect, useRef, useState } from "react";
import type {
  AgentRecord,
  ChannelRecord,
  TaskLogRecord,
  TaskRecord,
  TaskStatus,
} from "../../../src/shared/types.ts";
import { ChevronDownIcon } from "./Icons.tsx";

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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !editingTitle) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editingTitle, onClose]);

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

  const memberSet = new Set(channel.agentIds);
  const orderedAgents = [
    ...agents.filter((a) => memberSet.has(a.id)),
    ...agents.filter((a) => !memberSet.has(a.id)),
  ];

  return (
    <aside className="w-[296px] shrink-0 border-l border-[#EAEAEF] bg-[#FFFFFF] flex flex-col px-[22px] py-[18px] text-[13px] leading-[1.7]">
      <div className="flex items-baseline justify-between pb-2.5 border-b border-[#EAEAEF]">
        <span className="text-[12.5px] text-[#8E8E96] tabular-nums">
          #{task.number} · 任务记录
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-[12.5px] text-[#8E8E96] hover:text-[#18181A] transition cursor-pointer"
        >
          关闭
        </button>
      </div>

      <div className="flex-1 overflow-y-auto pt-3.5 space-y-4 no-scrollbar">
        <div>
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
                  setTitleDraft(task.title);
                  setEditingTitle(false);
                }
              }}
              className="w-full px-2 py-1 bg-[#FFFFFF] border border-[#18181A] text-[14.5px] font-medium text-[#18181A] outline-none"
            />
          ) : (
            <h3
              onClick={() => setEditingTitle(true)}
              title="点击修改标题"
              className={`text-[14.5px] font-medium leading-[1.5] cursor-text ${
                task.status === "done" ? "line-through text-[#8E8E96]" : "text-[#18181A]"
              }`}
            >
              {task.title}
            </h3>
          )}
        </div>

        <div className="border-t border-b border-[#EAEAEF] py-2.5 space-y-2 text-[13px]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[#8E8E96]">状态</span>
            <div className="flex items-center gap-2">
              {STATUS_OPTIONS.map((opt, idx) => {
                const active = task.status === opt.value;
                return (
                  <span key={opt.value} className="inline-flex items-center gap-2">
                    {idx > 0 && <span className="text-[#EAEAEF]">/</span>}
                    <button
                      type="button"
                      disabled={updating}
                      onClick={() => void handleStatusChange(opt.value)}
                      className={`transition cursor-pointer ${
                        active
                          ? "text-[#18181A] font-medium"
                          : "text-[#8E8E96] hover:text-[#18181A]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  </span>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[#8E8E96] shrink-0">负责人</span>
            <div className="relative">
              <select
                value={task.assigneeId ?? ""}
                disabled={updating}
                onChange={(e) => void handleAssigneeChange(e.target.value)}
                className="appearance-none pr-4 py-0.5 bg-transparent text-right text-[#18181A] outline-none cursor-pointer"
              >
                <option value="">未指派</option>
                {orderedAgents.map((ag) => (
                  <option key={ag.id} value={ag.id}>
                    {ag.name}
                  </option>
                ))}
              </select>
              <span className="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 text-[#8E8E96]">
                <ChevronDownIcon className="w-3 h-3" />
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[#8E8E96]">关联频道</span>
            <span className="text-[#18181A]"># {channel.name}</span>
          </div>
        </div>

        {(logsLoading || logs.length > 0) && (
          <div className="space-y-2">
            <div className="text-[12px] text-[#8E8E96]">执行记录</div>
            <div className="pl-3 border-l border-[#D4D4DC] font-mono text-[11.5px] space-y-2 leading-[1.6] max-h-[420px] overflow-y-auto no-scrollbar">
              {logs.length === 0 ? (
                <div className="text-[#8E8E96]">加载中…</div>
              ) : (
                logs.map((log) => {
                  const isBash = log.stepKind === "bash";
                  return (
                    <div key={log.id} className="break-words">
                      <span className="text-[#8E8E96] mr-2">{log.stepKind}</span>
                      <span className="text-[#52525B] whitespace-pre-wrap break-all">
                        {isBash && !log.detail.trim().startsWith("$")
                          ? `$ ${log.detail}`
                          : log.detail}
                      </span>
                    </div>
                  );
                })
              )}
              <div ref={logEndRef} />
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
