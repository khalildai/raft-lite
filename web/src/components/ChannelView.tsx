import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentRecord,
  ChannelRecord,
  MessageRecord,
  TaskLogRecord,
  TaskRecord,
  TaskStatus,
} from "../../../src/shared/types.ts";
import {
  ChevronDownIcon,
  CloseIcon,
  nextTaskStatus,
  TaskStatusIcon,
  taskStatusLabel,
} from "./Icons.tsx";
import { MessageContent } from "./MessageContent.tsx";
import { TaskDrawer } from "./TaskDrawer.tsx";

interface ChannelViewProps {
  channel: ChannelRecord;
  agents: AgentRecord[];
  messages: MessageRecord[];
  tasks: TaskRecord[];
  selectedTaskId: string | null;
  taskLogs: TaskLogRecord[];
  taskLogsLoading: boolean;
  onOpenEditChannel: () => void;
  onConfigureAssistant?: () => void;
  onStopAgent?: (agentId: string) => Promise<void>;
  onResetAgentSession?: (agentId: string) => Promise<void>;
  onSelectTask: (taskId: string | null) => void;
  onSendMessage: (content: string, taskId?: string) => Promise<void>;
  onCreateTask: (input: {
    title: string;
    assigneeId: string | null;
    sourceSeq: number | null;
    status: TaskStatus;
    announceContent?: string | null;
  }) => Promise<TaskRecord>;
  onUpdateTask: (
    taskId: string,
    patch: { title?: string; status?: TaskStatus; assigneeId?: string | null },
  ) => Promise<void>;
}

interface NewTaskModalState {
  open: boolean;
  title: string;
  assigneeId: string;
  status: TaskStatus;
  sourceSeq: number | null;
  fromComposer: boolean;
  composerRawText: string;
  postToChat: boolean;
}

function formatMessageTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function getSenderBadgeChar(msg: MessageRecord): string {
  if (msg.senderKind === "human") return "我";
  if (msg.senderKind === "system") return "#";
  const chars = Array.from((msg.senderName || msg.senderId || "A").trim());
  return (chars[0] ?? "A").toUpperCase();
}

function deriveTaskTitleFromText(text: string): string {
  const firstLine =
    text
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  const stripped = firstLine.replace(/^(@[\p{L}\p{N}_-]+\s*)+/gu, "").trim();
  const base = stripped || firstLine;
  return base.length > 80 ? `${base.slice(0, 80)}…` : base;
}

function detectMentionedAgentId(text: string, agents: AgentRecord[]): string | null {
  for (const ag of agents) {
    const handleRegex = new RegExp(`@${ag.handle}(?![a-z0-9_-])`, "i");
    if (handleRegex.test(text) || text.includes(`@${ag.name}`)) {
      return ag.id;
    }
  }
  return null;
}

export function ChannelView({
  channel,
  agents,
  messages,
  tasks,
  selectedTaskId,
  taskLogs,
  taskLogsLoading,
  onOpenEditChannel,
  onConfigureAssistant,
  onStopAgent,
  onResetAgentSession,
  onSelectTask,
  onSendMessage,
  onCreateTask,
  onUpdateTask,
}: ChannelViewProps) {
  const [tab, setTab] = useState<"chat" | "tasks">("chat");
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  // @mention autocomplete popup state
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionAnchorIdx, setMentionAnchorIdx] = useState<number>(-1);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);

  const [newTaskModal, setNewTaskModal] = useState<NewTaskModalState>({
    open: false,
    title: "",
    assigneeId: "",
    status: "todo",
    sourceSeq: null,
    fromComposer: false,
    composerRawText: "",
    postToChat: true,
  });
  const [creatingTask, setCreatingTask] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const msgContainerRef = useRef<HTMLDivElement | null>(null);
  const prevChannelIdRef = useRef<string>(channel.id);
  const prevMsgCountRef = useRef<number>(messages.length);

  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  const memberAgents = useMemo(
    () =>
      channel.agentIds
        .map((id) => agentById.get(id))
        .filter((a): a is AgentRecord => Boolean(a)),
    [channel.agentIds, agentById],
  );

  const tasksById = useMemo(() => new Map(tasks.map((t) => [t.id, t])), [tasks]);

  const tasksBySourceSeq = useMemo(() => {
    const map = new Map<number, TaskRecord>();
    for (const t of tasks) {
      if (t.sourceSeq !== null && !map.has(t.sourceSeq)) {
        map.set(t.sourceSeq, t);
      }
    }
    return map;
  }, [tasks]);

  const selectedTask = useMemo(
    () => (selectedTaskId ? tasksById.get(selectedTaskId) ?? null : null),
    [selectedTaskId, tasksById],
  );

  // Reset draft/mention menu on channel switch and scroll to bottom
  useEffect(() => {
    if (prevChannelIdRef.current !== channel.id) {
      prevChannelIdRef.current = channel.id;
      setMentionQuery(null);
      requestAnimationFrame(() => {
        if (msgContainerRef.current) {
          msgContainerRef.current.scrollTop = msgContainerRef.current.scrollHeight;
        }
      });
    }
  }, [channel.id]);

  // Auto-scroll when new messages arrive if near bottom
  useEffect(() => {
    const el = msgContainerRef.current;
    if (!el) return;
    const isInitialLoad = prevMsgCountRef.current === 0 && messages.length > 0;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (isInitialLoad || distanceFromBottom < 180) {
      el.scrollTop = el.scrollHeight;
    }
    prevMsgCountRef.current = messages.length;
  }, [messages.length]);

  // Auto-resize composer textarea height
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, 132)}px`;
  }, [draft]);

  const globalAssistant = useMemo(
    () => agents.find((a) => a.isAssistant) ?? null,
    [agents],
  );

  const mentionPool = useMemo(() => {
    const base = memberAgents.length > 0 ? [...memberAgents] : [...agents];
    if (globalAssistant && !base.some((a) => a.id === globalAssistant.id)) {
      base.push(globalAssistant);
    }
    return base;
  }, [memberAgents, agents, globalAssistant]);

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return mentionPool.filter(
      (a) => a.handle.toLowerCase().includes(q) || a.name.toLowerCase().includes(q),
    );
  }, [mentionQuery, mentionPool]);

  const updateDraftWithMentionCheck = (value: string, caretPos: number | null) => {
    setDraft(value);
    if (caretPos === null) {
      setMentionQuery(null);
      return;
    }
    const beforeCaret = value.slice(0, caretPos);
    const match = /(?:^|\s)@([\p{L}\p{N}_-]*)$/u.exec(beforeCaret);
    if (match) {
      const atPos = beforeCaret.lastIndexOf("@");
      setMentionAnchorIdx(atPos);
      setMentionQuery(match[1] ?? "");
      setMentionActiveIdx(0);
    } else {
      setMentionQuery(null);
    }
  };

  const applyMentionCandidate = (ag: AgentRecord) => {
    const ta = textareaRef.current;
    const caret = ta?.selectionStart ?? draft.length;
    const start = mentionAnchorIdx >= 0 ? mentionAnchorIdx : draft.length;
    const prefix = draft.slice(0, start);
    const suffix = draft.slice(caret);
    const inserted = `@${ag.handle} `;
    const nextValue = `${prefix}${inserted}${suffix}`;
    setDraft(nextValue);
    setMentionQuery(null);

    requestAnimationFrame(() => {
      if (ta) {
        ta.focus();
        const pos = prefix.length + inserted.length;
        ta.setSelectionRange(pos, pos);
      }
    });
  };

  const insertChipMention = (ag: AgentRecord) => {
    const ta = textareaRef.current;
    const token = `@${ag.handle} `;
    if (draft.includes(`@${ag.handle}`)) {
      ta?.focus();
      return;
    }
    const start = ta?.selectionStart ?? draft.length;
    const end = ta?.selectionEnd ?? draft.length;
    const needsLeadingSpace = start > 0 && !/\s$/.test(draft.slice(0, start));
    const chunk = `${needsLeadingSpace ? " " : ""}${token}`;
    const nextValue = `${draft.slice(0, start)}${chunk}${draft.slice(end)}`;
    setDraft(nextValue);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      if (ta) {
        ta.focus();
        const pos = start + chunk.length;
        ta.setSelectionRange(pos, pos);
      }
    });
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || sending) return;

    // Built-in lightweight local slash commands (/stop, /clear)
    if (text === "/stop") {
      setDraft("");
      setMentionQuery(null);
      if (onStopAgent) {
        await Promise.all(workingMembers.map((ag) => onStopAgent(ag.id)));
      }
      return;
    }
    if (text === "/clear") {
      setDraft("");
      setMentionQuery(null);
      if (onResetAgentSession) {
        const targets = memberAgents.length > 0 ? memberAgents : globalAssistant ? [globalAssistant] : [];
        await Promise.all(targets.map((ag) => onResetAgentSession(ag.id)));
      }
      return;
    }

    setSending(true);
    setMentionQuery(null);
    try {
      await onSendMessage(text);
      setDraft("");
    } finally {
      setSending(false);
    }
  };

  const openNewTaskModal = (opts?: {
    initialTitle?: string;
    sourceSeq?: number | null;
    suggestedAssigneeId?: string | null;
    fromComposer?: boolean;
    composerRawText?: string;
  }) => {
    const pool = memberAgents.length > 0 ? memberAgents : agents;
    const defaultAssignee =
      opts?.suggestedAssigneeId ??
      (opts?.initialTitle ? detectMentionedAgentId(opts.initialTitle, pool) : null) ??
      pool[0]?.id ??
      "";

    setNewTaskModal({
      open: true,
      title: opts?.initialTitle ?? "",
      assigneeId: defaultAssignee,
      status: "todo",
      sourceSeq: opts?.sourceSeq ?? null,
      fromComposer: Boolean(opts?.fromComposer),
      composerRawText: opts?.composerRawText ?? "",
      postToChat: opts?.sourceSeq ? false : tab === "chat" || Boolean(opts?.fromComposer),
    });
  };

  const handleSubmitNewTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = newTaskModal.title.trim();
    if (!cleanTitle || creatingTask) return;

    setCreatingTask(true);
    try {
      const assignee = newTaskModal.assigneeId
        ? agentById.get(newTaskModal.assigneeId) ?? null
        : null;

      let announceContent: string | null = null;
      if (!newTaskModal.sourceSeq && newTaskModal.postToChat) {
        if (newTaskModal.fromComposer && newTaskModal.composerRawText.trim()) {
          announceContent = newTaskModal.composerRawText.trim();
        } else if (assignee) {
          announceContent = `@${assignee.handle} 请跟进任务：${cleanTitle}`;
        } else {
          announceContent = `新建任务：${cleanTitle}`;
        }
      }

      const created = await onCreateTask({
        title: cleanTitle,
        assigneeId: newTaskModal.assigneeId || null,
        sourceSeq: newTaskModal.sourceSeq,
        status: newTaskModal.status,
        announceContent,
      });

      if (newTaskModal.fromComposer) {
        setDraft("");
      }
      setNewTaskModal((prev) => ({ ...prev, open: false }));
      onSelectTask(created.id);
    } finally {
      setCreatingTask(false);
    }
  };

  // Working agents in this channel (including @assistant if summoned here)
  const workingMembers = useMemo(() => {
    const list = memberAgents.filter((a) => a.status === "working");
    if (
      globalAssistant &&
      globalAssistant.status === "working" &&
      !list.some((a) => a.id === globalAssistant.id) &&
      (channel.isDirect ||
        channel.name === "assistant" ||
        globalAssistant.activityDetail?.includes(`#${channel.name}`))
    ) {
      list.push(globalAssistant);
    }
    return list;
  }, [memberAgents, globalAssistant, channel.isDirect, channel.name]);

  const errorMembers = useMemo(
    () => memberAgents.filter((a) => a.status === "error" && a.lastError),
    [memberAgents],
  );

  // Grouped tasks for Tasks tab
  const doingTasks = useMemo(
    () => tasks.filter((t) => t.status === "doing"),
    [tasks],
  );
  const todoTasks = useMemo(
    () => tasks.filter((t) => t.status === "todo"),
    [tasks],
  );
  const doneTasks = useMemo(
    () => tasks.filter((t) => t.status === "done"),
    [tasks],
  );

  const findActiveTaskForAgent = (agentId: string): TaskRecord | null => {
    return (
      doingTasks.find((t) => t.assigneeId === agentId) ??
      todoTasks.find((t) => t.assigneeId === agentId) ??
      null
    );
  };

  const resolveLinkedTask = (msg: MessageRecord): TaskRecord | null => {
    if (msg.taskId) {
      return tasksById.get(msg.taskId) ?? msg.task ?? null;
    }
    if (msg.task) {
      return tasksById.get(msg.task.id) ?? msg.task;
    }
    return tasksBySourceSeq.get(msg.seq) ?? null;
  };

  const isAssistantRoom = Boolean(channel.isDirect || channel.name === "assistant");
  const primaryAssistant = memberAgents.find((a) => a.isAssistant) ?? memberAgents[0] ?? null;

  return (
    <main className="flex-1 flex min-w-0 bg-[#FFFFFF]">
      {/* Left/Center Main Pane */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* 48px Channel Header */}
        <header className="h-[48px] shrink-0 px-5 border-b border-[#E5E5E7] flex items-center justify-between gap-4">
          {isAssistantRoom ? (
            <>
              <div className="flex items-center gap-3 min-w-0">
                <span className="font-medium text-sm text-[#141416] truncate">
                  {primaryAssistant?.name || "助手"}
                </span>
                <span className="font-mono text-[11px] text-[#787880] truncate">
                  全局主助手 · {primaryAssistant?.engine ?? "local"}
                  {primaryAssistant?.model ? ` (${primaryAssistant.model})` : ""}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {primaryAssistant && onResetAgentSession && (
                  <button
                    type="button"
                    onClick={() => void onResetAgentSession(primaryAssistant.id)}
                    title="重置当前会话上下文（保留 MEMORY.md 长期记忆）"
                    className="px-2.5 py-1 rounded border border-[#E5E5E7] text-xs text-[#787880] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
                  >
                    重置上下文
                  </button>
                )}
                {onConfigureAssistant && (
                  <button
                    type="button"
                    onClick={onConfigureAssistant}
                    className="px-2.5 py-1 rounded border border-[#E5E5E7] text-xs text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
                  >
                    配置助手
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-3.5 min-w-0">
                <span className="font-medium text-sm text-[#141416] truncate">
                  <span className="font-mono text-[#787880] mr-0.5">#</span>{" "}
                  {channel.name}
                </span>

                {/* 对话 / 任务 Toggle */}
                <div className="flex items-center gap-1 text-xs shrink-0">
                  <button
                    type="button"
                    onClick={() => setTab("chat")}
                    className={`px-2.5 py-1 rounded transition cursor-pointer ${
                      tab === "chat"
                        ? "bg-[#FAFAFA] border border-[#E5E5E7] font-medium text-[#141416]"
                        : "border border-transparent text-[#787880] hover:text-[#141416]"
                    }`}
                  >
                    对话
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab("tasks")}
                    className={`px-2.5 py-1 rounded transition cursor-pointer ${
                      tab === "tasks"
                        ? "bg-[#FAFAFA] border border-[#E5E5E7] font-medium text-[#141416]"
                        : "border border-transparent text-[#787880] hover:text-[#141416]"
                    }`}
                  >
                    任务 <span className="font-mono">{tasks.length}</span>
                  </button>
                </div>

                {/* Edit Members Button */}
                <button
                  type="button"
                  onClick={onOpenEditChannel}
                  className="px-2 py-0.5 rounded border border-[#E5E5E7] text-[11px] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] transition shrink-0 cursor-pointer"
                >
                  成员 <span className="font-mono">{channel.agentIds.length}</span>
                </button>
              </div>

              <div className="flex items-center gap-3 text-xs shrink-0">
                {channel.workdir && (
                  <span
                    title={channel.workdir}
                    className="font-mono text-[#787880] max-w-[260px] truncate hidden sm:inline"
                  >
                    {channel.workdir}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => openNewTaskModal()}
                  className="px-2.5 py-1 rounded-md bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] font-medium transition cursor-pointer"
                >
                  新建任务
                </button>
              </div>
            </>
          )}
        </header>

        {/* ================================================================= */}
        {/* TAB 1: CHAT MODE                                                  */}
        {/* ================================================================= */}
        {tab === "chat" || isAssistantRoom ? (
          <>
            <div
              ref={msgContainerRef}
              className="flex-1 overflow-y-auto px-6 py-5 space-y-5"
            >
              {messages.length === 0 ? (
                isAssistantRoom ? (
                  <div className="py-12 max-w-lg mx-auto space-y-4 text-xs">
                    <div className="space-y-1">
                      <div className="text-sm font-medium text-[#141416]">
                        直接告诉主助手你想组建什么团队或推进什么任务
                      </div>
                      <p className="text-[#787880] leading-relaxed">
                        主助手拥有全局管理权限，可自动扫描本机引擎、创建不同职责的 Agent、新建项目频道并拆解跟进任务。
                      </p>
                    </div>
                    <div className="space-y-2">
                      {[
                        "查看我电脑上已就绪的引擎，创建一个研发 Agent、新建一个项目频道并在里面建一个初始任务",
                        "汇报当前所有频道、团队成员状态和未完成任务概览",
                        "帮我配齐一个架构师 + 研发 + 测试的三人协作频道",
                      ].map((prompt) => (
                        <button
                          key={prompt}
                          type="button"
                          onClick={() => {
                            setDraft(prompt);
                            textareaRef.current?.focus();
                          }}
                          className="w-full px-3.5 py-2.5 rounded-lg border border-[#E5E5E7] bg-[#FAFAFA] hover:bg-[#F4F4F5] text-left text-[#141416] transition cursor-pointer"
                        >
                          {prompt}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="py-12 max-w-lg mx-auto text-center space-y-2 text-xs text-[#787880]">
                    <div className="text-sm font-medium text-[#141416]">
                      #{channel.name} 频道已就绪
                    </div>
                    <p className="leading-relaxed">
                      {memberAgents.length > 0
                        ? `本频道已有 ${memberAgents.map((a) => `${a.name} (@${a.handle})`).join("、")}。输入 @ 点名即可让对应 Agent 介入分析或认领任务。`
                        : "当前频道尚未添加成员 Agent，可让主助手拉人或点击上方「成员 0」勾选加入。"}
                    </p>
                  </div>
                )
              ) : (
                messages.map((msg) => {
                  const linkedTask = resolveLinkedTask(msg);
                  const linkedAssignee = linkedTask?.assigneeId
                    ? agentById.get(linkedTask.assigneeId) ?? null
                    : null;
                  const senderAgent =
                    msg.senderKind === "agent" ? agentById.get(msg.senderId) ?? null : null;
                  const engineLabel = msg.senderEngine || senderAgent?.engine || null;
                  const timeStr = formatMessageTime(msg.createdAt);

                  return (
                    <div key={msg.seq} className="group flex gap-3 max-w-4xl">
                      {/* Monochrome 24x24 Square Initial Badge */}
                      <div className="w-6 h-6 rounded bg-[#FAFAFA] border border-[#E5E5E7] text-[11px] font-medium text-[#141416] flex items-center justify-center shrink-0 mt-0.5 select-none">
                        {getSenderBadgeChar(msg)}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-baseline gap-2 min-w-0">
                            <span className="font-medium text-[13px] text-[#141416] truncate">
                              {msg.senderName || (msg.senderKind === "human" ? "我" : msg.senderId)}
                            </span>
                            <span className="text-[11px] font-mono text-[#787880] shrink-0">
                              {engineLabel ? `${engineLabel} · ${timeStr}` : timeStr}
                            </span>
                          </div>

                          {/* Hover ghost button: 转为任务 / 查看任务 */}
                          {linkedTask ? (
                            <button
                              type="button"
                              onClick={() => onSelectTask(linkedTask.id)}
                              className="opacity-0 group-hover:opacity-100 focus:opacity-100 px-2 py-0.5 rounded text-[11px] font-mono text-[#787880] hover:text-[#141416] hover:bg-[#F4F4F5] transition shrink-0 cursor-pointer"
                            >
                              #{linkedTask.number} 详情
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                openNewTaskModal({
                                  initialTitle: deriveTaskTitleFromText(msg.content),
                                  sourceSeq: msg.seq,
                                  suggestedAssigneeId:
                                    detectMentionedAgentId(msg.content, memberAgents) ??
                                    (msg.senderKind === "agent" ? msg.senderId : null),
                                })
                              }
                              className="opacity-0 group-hover:opacity-100 focus:opacity-100 px-2 py-0.5 rounded text-[11px] text-[#787880] hover:text-[#141416] hover:bg-[#F4F4F5] transition shrink-0 cursor-pointer"
                            >
                              转为任务
                            </button>
                          )}
                        </div>

                        <MessageContent content={msg.content} />

                        {/* Minimal Inline Task Bar */}
                        {linkedTask && (
                          <button
                            type="button"
                            onClick={() => onSelectTask(linkedTask.id)}
                            className={`mt-2.5 w-full px-3 py-2 rounded-lg bg-[#FAFAFA] border text-left flex items-center justify-between text-xs transition cursor-pointer ${
                              selectedTaskId === linkedTask.id
                                ? "border-[#141416]/45"
                                : "border-[#E5E5E7] hover:border-[#141416]/35"
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <TaskStatusIcon status={linkedTask.status} />
                              <span className="font-mono text-[#787880] shrink-0">
                                #{linkedTask.number}
                              </span>
                              <span
                                className={`font-medium truncate ${
                                  linkedTask.status === "done"
                                    ? "line-through text-[#787880]"
                                    : "text-[#141416]"
                                }`}
                              >
                                {linkedTask.title}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-[#787880] shrink-0 ml-3">
                              {linkedAssignee ? `@${linkedAssignee.name} · ` : ""}
                              {taskStatusLabel(linkedTask.status)} →
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Quiet Live Activity Strip + Composer */}
            <div className="px-5 pb-3.5 pt-2.5 space-y-2 border-t border-[#E5E5E7] bg-[#FFFFFF]">
              {/* Working Member Agents Live Strip */}
              {workingMembers.map((ag) => {
                const activeTask = findActiveTaskForAgent(ag.id);
                return (
                  <div
                    key={ag.id}
                    className="flex items-center justify-between gap-3 text-[11.5px] font-mono text-[#787880] px-1"
                  >
                    <span
                      onClick={() => {
                        if (activeTask) onSelectTask(activeTask.id);
                      }}
                      className={`flex items-center gap-2 min-w-0 truncate ${
                        activeTask ? "cursor-pointer hover:text-[#141416]" : ""
                      }`}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-[#141416] shrink-0 raft-working-dot" />
                      <span className="truncate">
                        {ag.name} ({ag.engine}) 正在执行
                        {activeTask ? ` #${activeTask.number}` : ""} ·{" "}
                        {ag.activityDetail || "思考中…"}
                      </span>
                    </span>
                    <div className="flex items-center gap-2.5 shrink-0">
                      {activeTask && (
                        <button
                          type="button"
                          onClick={() => onSelectTask(activeTask.id)}
                          className="hover:text-[#141416] transition cursor-pointer"
                        >
                          查看记录 →
                        </button>
                      )}
                      {onStopAgent && (
                        <button
                          type="button"
                          onClick={() => void onStopAgent(ag.id)}
                          className="px-1.5 py-0.5 rounded border border-[#E5E5E7] text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
                        >
                          停止
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Error Member Notice (subtle #B91C1C text only) */}
              {errorMembers.map((ag) => (
                <div
                  key={`err-${ag.id}`}
                  className="text-[11.5px] font-mono text-[#B91C1C] px-1 truncate"
                >
                  {ag.name} ({ag.engine}) 执行异常 · {ag.lastError}
                </div>
              ))}

              {/* Quick @Agent Clickable Chips */}
              {mentionPool.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 px-0.5">
                  {mentionPool.map((ag) => (
                    <button
                      key={ag.id}
                      type="button"
                      onClick={() => insertChipMention(ag)}
                      className="px-2 py-0.5 rounded bg-[#F4F4F5] hover:bg-[#E5E5E7]/70 text-[11px] text-[#52525B] hover:text-[#141416] font-mono transition cursor-pointer"
                      title={`点击在输入框插入 @${ag.handle}`}
                    >
                      @{ag.handle}
                      {ag.name.toLowerCase() !== ag.handle ? ` · ${ag.name}` : ""}
                    </button>
                  ))}
                </div>
              )}

              {/* Composer Box with @ Autocomplete Popover */}
              <div className="relative">
                {mentionQuery !== null && mentionCandidates.length > 0 && (
                  <div className="absolute bottom-full left-0 mb-1.5 w-64 rounded-lg bg-[#FFFFFF] border border-[#E5E5E7] divide-y divide-[#E5E5E7] shadow-sm z-20 overflow-hidden text-xs">
                    {mentionCandidates.map((ag, idx) => (
                      <button
                        key={ag.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          applyMentionCandidate(ag);
                        }}
                        className={`w-full px-3 py-2 text-left flex items-center justify-between cursor-pointer ${
                          idx === mentionActiveIdx
                            ? "bg-[#F4F4F5] font-medium text-[#141416]"
                            : "text-[#52525B] hover:bg-[#FAFAFA]"
                        }`}
                      >
                        <span>
                          {ag.name}{" "}
                          <span className="font-mono text-[11px] text-[#787880] ml-1">
                            @{ag.handle}
                          </span>
                        </span>
                        <span className="font-mono text-[11px] text-[#787880]">{ag.engine}</span>
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex items-end gap-2 px-3 py-2 rounded-lg border border-[#E5E5E7] focus-within:border-[#141416]/50 bg-[#FAFAFA] transition">
                  <textarea
                    ref={textareaRef}
                    rows={1}
                    value={draft}
                    onChange={(e) =>
                      updateDraftWithMentionCheck(e.target.value, e.target.selectionStart)
                    }
                    onKeyDown={(e) => {
                      // CRITICAL: Respect macOS Chinese Pinyin IME composition
                      if (e.nativeEvent.isComposing || e.keyCode === 229) {
                        return;
                      }

                      if (mentionQuery !== null && mentionCandidates.length > 0) {
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setMentionActiveIdx((i) => (i + 1) % mentionCandidates.length);
                          return;
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setMentionActiveIdx(
                            (i) => (i - 1 + mentionCandidates.length) % mentionCandidates.length,
                          );
                          return;
                        }
                        if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                          e.preventDefault();
                          const chosen = mentionCandidates[mentionActiveIdx] ?? mentionCandidates[0];
                          if (chosen) applyMentionCandidate(chosen);
                          return;
                        }
                        if (e.key === "Escape") {
                          e.preventDefault();
                          setMentionQuery(null);
                          return;
                        }
                      }

                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend();
                      }
                    }}
                    placeholder={
                      memberAgents.length > 0
                        ? `发消息，输入 @ 点名 Agent（如 ${memberAgents
                            .slice(0, 2)
                            .map((a) => `@${a.handle}`)
                            .join(" ")}）…`
                        : "发消息，按 Enter 发送，Shift+Enter 换行…"
                    }
                    className="flex-1 bg-transparent text-[13.5px] leading-relaxed text-[#141416] placeholder:text-[#787880] outline-none resize-none max-h-[132px]"
                  />

                  <div className="flex items-center gap-1.5 shrink-0 pb-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        openNewTaskModal({
                          initialTitle: draft.trim() ? deriveTaskTitleFromText(draft) : "",
                          fromComposer: Boolean(draft.trim()),
                          composerRawText: draft,
                        })
                      }
                      className="px-2 py-1 rounded text-xs text-[#787880] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
                    >
                      转为任务
                    </button>
                    <button
                      type="button"
                      disabled={!draft.trim() || sending}
                      onClick={handleSend}
                      className="px-3 py-1 rounded-md bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] disabled:opacity-40 text-xs font-medium transition cursor-pointer"
                    >
                      {sending ? "发送中" : "发送"}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        ) : (
          /* ================================================================= */
          /* TAB 2: GROUPED TASKS LIST MODE                                    */
          /* ================================================================= */
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6 text-[13px]">
            {tasks.length === 0 ? (
              <div className="py-16 text-center space-y-3 text-xs text-[#787880]">
                <div>当前频道暂无任务</div>
                <button
                  type="button"
                  onClick={() => openNewTaskModal()}
                  className="px-3 py-1.5 rounded-md bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] font-medium transition cursor-pointer"
                >
                  创建第一个任务
                </button>
              </div>
            ) : (
              [
                { key: "doing" as const, title: "进行中", items: doingTasks },
                { key: "todo" as const, title: "待办", items: todoTasks },
                { key: "done" as const, title: "已完成", items: doneTasks },
              ].map((group, groupIdx) => (
                <div key={group.key}>
                  <div className="pb-2 border-b border-[#E5E5E7] flex items-center justify-between text-xs text-[#787880]">
                    <span>
                      {group.title} · <span className="font-mono">{group.items.length}</span>
                    </span>
                    {groupIdx === 0 && <span>负责人</span>}
                  </div>

                  {group.items.length === 0 ? (
                    <div className="py-2.5 text-xs text-[#787880]">暂无{group.title}任务</div>
                  ) : (
                    <div className="divide-y divide-[#E5E5E7]">
                      {group.items.map((t) => {
                        const assignee = t.assigneeId ? agentById.get(t.assigneeId) ?? null : null;
                        const isSelected = selectedTaskId === t.id;
                        const isDone = t.status === "done";

                        return (
                          <div
                            key={t.id}
                            onClick={() => onSelectTask(t.id)}
                            className={`py-2.5 flex items-center justify-between gap-4 px-2 -mx-2 rounded cursor-pointer transition ${
                              isSelected
                                ? "bg-[#F4F4F5]"
                                : "hover:bg-[#FAFAFA]"
                            } ${isDone ? "text-[#787880]" : "text-[#141416]"}`}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <button
                                type="button"
                                title="点击切换任务状态 (待办 → 进行中 → 已完成)"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onUpdateTask(t.id, { status: nextTaskStatus(t.status) });
                                }}
                                className="p-0.5 -m-0.5 rounded hover:bg-[#E5E5E7]/60 transition cursor-pointer shrink-0"
                              >
                                <TaskStatusIcon status={t.status} />
                              </button>
                              <span className="font-mono text-xs text-[#787880] w-9 shrink-0">
                                #{t.number}
                              </span>
                              <span
                                className={`truncate ${
                                  isDone ? "line-through" : "font-medium"
                                }`}
                              >
                                {t.title}
                              </span>
                            </div>

                            <span className="text-xs text-[#787880] font-mono shrink-0">
                              {assignee ? `@${assignee.name} · ${assignee.engine}` : "未指派"}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Right Collapsible Task Detail Drawer (312px) */}
      {selectedTask && (
        <TaskDrawer
          task={selectedTask}
          channel={channel}
          agents={agents}
          logs={taskLogs}
          logsLoading={taskLogsLoading}
          onClose={() => onSelectTask(null)}
          onUpdateTask={onUpdateTask}
        />
      )}

      {/* Minimal Monochrome New Task Modal */}
      {newTaskModal.open && (
        <div
          onClick={() => setNewTaskModal((prev) => ({ ...prev, open: false }))}
          className="fixed inset-0 bg-[#141416]/25 flex items-center justify-center p-4 z-50"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmitNewTask}
            className="w-full max-w-sm rounded-xl bg-[#FFFFFF] border border-[#E5E5E7] p-4 space-y-3.5 text-xs shadow-sm"
          >
            <div className="flex items-center justify-between font-medium text-sm text-[#141416]">
              <span>
                {newTaskModal.sourceSeq
                  ? `将消息 #${newTaskModal.sourceSeq} 转为任务`
                  : "新建任务"}
              </span>
              <button
                type="button"
                onClick={() => setNewTaskModal((prev) => ({ ...prev, open: false }))}
                className="p-1 text-[#787880] hover:text-[#141416] cursor-pointer"
              >
                <CloseIcon />
              </button>
            </div>

            <div>
              <label className="block text-[#787880] mb-1">任务标题</label>
              <input
                type="text"
                autoFocus
                value={newTaskModal.title}
                onChange={(e) =>
                  setNewTaskModal((prev) => ({ ...prev, title: e.target.value }))
                }
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) {
                    e.stopPropagation();
                  }
                }}
                placeholder="输入简明的任务目标…"
                className="w-full px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] focus:border-[#141416] text-[#141416] outline-none transition"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-[#787880] shrink-0">指派给</span>
              <div className="relative flex-1 max-w-[220px]">
                <select
                  value={newTaskModal.assigneeId}
                  onChange={(e) =>
                    setNewTaskModal((prev) => ({ ...prev, assigneeId: e.target.value }))
                  }
                  className="w-full appearance-none pl-2.5 pr-7 py-1.5 rounded bg-[#FAFAFA] border border-[#E5E5E7] focus:border-[#141416] font-mono text-[#141416] outline-none cursor-pointer"
                >
                  <option value="">未指派</option>
                  {(memberAgents.length > 0 ? memberAgents : agents).map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      @{ag.handle} · {ag.name} ({ag.engine})
                    </option>
                  ))}
                </select>
                <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[#787880]">
                  <ChevronDownIcon />
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-[#787880]">初始状态</span>
              <div className="inline-flex rounded-md border border-[#E5E5E7] bg-[#FAFAFA] p-0.5">
                {(["todo", "doing"] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setNewTaskModal((prev) => ({ ...prev, status: st }))}
                    className={`px-2.5 py-0.5 rounded text-[11px] transition cursor-pointer ${
                      newTaskModal.status === st
                        ? "bg-[#141416] text-[#FFFFFF] font-medium"
                        : "text-[#787880] hover:text-[#141416]"
                    }`}
                  >
                    {taskStatusLabel(st)}
                  </button>
                ))}
              </div>
            </div>

            {!newTaskModal.sourceSeq && (
              <label className="flex items-center justify-between gap-2 pt-0.5 text-[#52525B] cursor-pointer">
                <span>同步发送到群聊（含内联任务条）</span>
                <input
                  type="checkbox"
                  checked={newTaskModal.postToChat}
                  onChange={(e) =>
                    setNewTaskModal((prev) => ({ ...prev, postToChat: e.target.checked }))
                  }
                  className="accent-[#141416] w-3.5 h-3.5 cursor-pointer"
                />
              </label>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNewTaskModal((prev) => ({ ...prev, open: false }))}
                className="px-3 py-1.5 rounded-md border border-[#E5E5E7] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!newTaskModal.title.trim() || creatingTask}
                className="px-3.5 py-1.5 rounded-md bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] disabled:opacity-40 font-medium transition cursor-pointer"
              >
                {creatingTask ? "创建中…" : "创建"}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
