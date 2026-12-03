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
  ArrowRightIcon,
  ChevronDownIcon,
  CloseIcon,
  nextTaskStatus,
  PlusIcon,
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
  tab: "chat" | "tasks";
  onChangeTab: (tab: "chat" | "tasks") => void;
  selectedTaskId: string | null;
  taskLogs: TaskLogRecord[];
  taskLogsLoading: boolean;
  onOpenEditChannel: () => void;
  onConfigureAssistant?: () => void;
  onNavigateAgents: (agentId: string | null) => void;
  onNavigateEngines: () => void;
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
  if (msg.senderKind === "human") return "你";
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
  tab,
  onChangeTab,
  selectedTaskId,
  taskLogs,
  taskLogsLoading,
  onOpenEditChannel,
  onConfigureAssistant,
  onNavigateAgents,
  onNavigateEngines,
  onStopAgent,
  onResetAgentSession,
  onSelectTask,
  onSendMessage,
  onCreateTask,
  onUpdateTask,
}: ChannelViewProps) {
  const [draft, setDraft] = useState("");
  const [composeTaskId, setComposeTaskId] = useState<string>("");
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

  const doingTasks = useMemo(() => tasks.filter((t) => t.status === "doing"), [tasks]);
  const todoTasks = useMemo(() => tasks.filter((t) => t.status === "todo"), [tasks]);
  const doneTasks = useMemo(() => tasks.filter((t) => t.status === "done"), [tasks]);

  // Focused task for Companion Bottom Bento Island
  const focusedTask = useMemo(() => {
    if (selectedTaskId) {
      const explicit = tasksById.get(selectedTaskId);
      if (explicit) return explicit;
    }
    return doingTasks[0] ?? todoTasks[0] ?? tasks[0] ?? null;
  }, [selectedTaskId, tasksById, doingTasks, todoTasks, tasks]);

  // Reset mention menu & compose task on channel switch and scroll to bottom
  useEffect(() => {
    if (prevChannelIdRef.current !== channel.id) {
      prevChannelIdRef.current = channel.id;
      setMentionQuery(null);
      setComposeTaskId("");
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
    ta.style.height = `${Math.min(Math.max(ta.scrollHeight, 30), 112)}px`;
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
    if (tab !== "chat") {
      onChangeTab("chat");
    }
    requestAnimationFrame(() => {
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
        if (textareaRef.current) {
          textareaRef.current.focus();
          const pos = start + chunk.length;
          textareaRef.current.setSelectionRange(pos, pos);
        }
      });
    });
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
        const targets =
          memberAgents.length > 0 ? memberAgents : globalAssistant ? [globalAssistant] : [];
        await Promise.all(targets.map((ag) => onResetAgentSession(ag.id)));
      }
      return;
    }

    setSending(true);
    setMentionQuery(null);
    try {
      const validTaskId =
        composeTaskId && tasksById.has(composeTaskId) ? composeTaskId : undefined;
      await onSendMessage(text, validTaskId);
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
  const primaryAssistant = memberAgents.find((a) => a.isAssistant) ?? globalAssistant ?? null;

  return (
    <div className="flex-1 flex items-stretch gap-[14px] min-w-0 min-h-0">
      {/* ===================================================================== */}
      {/* CENTER DAYLIGHT HALL ISLAND (flex-1, rounded 20px)                    */}
      {/* ===================================================================== */}
      <main className="flex-1 nordic-island flex flex-col min-w-0 min-h-0 relative overflow-hidden">
        {/* Hall Header with Segmented Pill Toggle */}
        <header className="px-5 py-3 border-b border-[#ECEEF2] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <h1 className="font-semibold text-[15.5px] tracking-tight text-[#1E2024] truncate">
              {isAssistantRoom ? (
                <span>#{channel.name}</span>
              ) : (
                <>
                  <span className="text-[#7C828D] font-mono mr-0.5">#</span>
                  {channel.name}
                </>
              )}
            </h1>

            {isAssistantRoom ? (
              <span className="px-2.5 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[11px] text-[#7C828D] truncate">
                {primaryAssistant?.name || "主助手"} · {primaryAssistant?.engine ?? "local"}
              </span>
            ) : channel.workdir ? (
              <span
                title={channel.workdir}
                className="px-2.5 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[11px] text-[#7C828D] max-w-[260px] truncate hidden sm:inline-block"
              >
                {channel.workdir}
              </span>
            ) : null}

            {!isAssistantRoom ? (
              <button
                type="button"
                onClick={onOpenEditChannel}
                className="px-2.5 py-0.5 rounded-full bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] text-[11px] text-[#4A4F59] hover:text-[#1E2024] transition cursor-pointer shrink-0"
              >
                频道设置 · <span className="font-mono">{channel.agentIds.length}</span>
              </button>
            ) : (
              <div className="flex items-center gap-1.5 shrink-0">
                {primaryAssistant && onResetAgentSession && (
                  <button
                    type="button"
                    onClick={() => void onResetAgentSession(primaryAssistant.id)}
                    title="重置当前会话上下文（保留 MEMORY.md 长期记忆）"
                    className="px-2.5 py-0.5 rounded-full bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] text-[11px] text-[#7C828D] hover:text-[#1E2024] transition cursor-pointer"
                  >
                    重置上下文
                  </button>
                )}
                {onConfigureAssistant && (
                  <button
                    type="button"
                    onClick={onConfigureAssistant}
                    className="px-2.5 py-0.5 rounded-full bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] text-[11px] text-[#4A4F59] hover:text-[#1E2024] transition cursor-pointer"
                  >
                    配置主助手
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Segmented Pill Toggle */}
          <div className="inline-flex items-center p-[3px] rounded-full bg-[#F1F3F6] gap-0.5 overflow-x-auto max-w-full">
            <button
              type="button"
              onClick={() => onChangeTab("chat")}
              className={`px-3 py-1 rounded-full text-xs whitespace-nowrap transition cursor-pointer ${
                tab === "chat" || isAssistantRoom
                  ? "bg-[#FFFFFF] text-[#1E2024] font-medium shadow-[0_1px_4px_rgba(15,23,42,0.06)]"
                  : "text-[#7C828D] hover:text-[#1E2024]"
              }`}
            >
              对话流
            </button>
            {!isAssistantRoom && (
              <button
                type="button"
                onClick={() => onChangeTab("tasks")}
                className={`px-3 py-1 rounded-full text-xs whitespace-nowrap transition cursor-pointer ${
                  tab === "tasks"
                    ? "bg-[#FFFFFF] text-[#1E2024] font-medium shadow-[0_1px_4px_rgba(15,23,42,0.06)]"
                    : "text-[#7C828D] hover:text-[#1E2024]"
                }`}
              >
                任务看板{tasks.length > 0 ? ` (${tasks.length})` : ""}
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigateAgents(agents[0]?.id ?? null)}
              className="px-3 py-1 rounded-full text-xs text-[#7C828D] hover:text-[#1E2024] whitespace-nowrap transition cursor-pointer"
            >
              团队成员 & ROLE.md
            </button>
            <button
              type="button"
              onClick={onNavigateEngines}
              className="px-3 py-1 rounded-full text-xs text-[#7C828D] hover:text-[#1E2024] whitespace-nowrap transition cursor-pointer"
            >
              本地引擎
            </button>
          </div>
        </header>

        {/* =================================================================== */}
        {/* SUBVIEW 1: DIALOGUE STREAM + GENTLE FLOATING PILL COMPOSER          */}
        {/* =================================================================== */}
        {tab === "chat" || isAssistantRoom ? (
          <>
            <div
              ref={msgContainerRef}
              className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 pt-5 pb-36"
            >
              <div className="max-w-[820px] mx-auto space-y-3.5">
                {messages.length === 0 ? (
                  isAssistantRoom ? (
                    <div className="py-10 max-w-lg mx-auto space-y-4 text-xs">
                      <div className="rounded-[18px] bg-[#F7F8FA] border border-[#ECEEF2] p-5 space-y-2">
                        <div className="text-[14px] font-semibold text-[#1E2024]">
                          直接告诉主助手你想组建什么团队或推进什么任务
                        </div>
                        <p className="text-[#7C828D] leading-relaxed">
                          主助手拥有本机编组权限，可自动盘点已就绪的 CLI 引擎、招募不同专长的 Agent、创建项目频道并拆解跟进任务。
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
                            className="w-full px-4 py-3 rounded-[14px] border border-[#ECEEF2] bg-[#FFFFFF] hover:bg-[#F7F8FA] hover:border-[#DDE1E8] text-left text-[#1E2024] shadow-[0_1px_4px_rgba(15,23,42,0.02)] transition cursor-pointer"
                          >
                            {prompt}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="py-14 max-w-md mx-auto text-center space-y-3 text-xs">
                      <div className="rounded-[18px] bg-[#F7F8FA] border border-[#ECEEF2] p-6 space-y-2.5">
                        <div className="text-[14px] font-semibold text-[#1E2024]">
                          #{channel.name} 频道已就绪
                        </div>
                        <p className="text-[#7C828D] leading-relaxed">
                          {memberAgents.length > 0
                            ? `本频道已有 ${memberAgents.map((a) => `${a.name} (@${a.handle})`).join("、")}。在下方胶囊输入框使用 @ 点名即可让对应 Agent 介入协作。`
                            : "当前频道尚未添加成员 Agent，可让主助手拉人或点击「频道设置」勾选加入。"}
                        </p>
                        <div className="pt-1 flex items-center justify-center gap-2">
                          <button
                            type="button"
                            onClick={onOpenEditChannel}
                            className="px-3 py-1.5 rounded-full bg-[#FFFFFF] border border-[#DDE1E8] text-[#1E2024] font-medium hover:bg-[#F1F3F6] transition cursor-pointer"
                          >
                            管理频道成员
                          </button>
                          <button
                            type="button"
                            onClick={() => openNewTaskModal()}
                            className="px-3 py-1.5 rounded-full bg-[#1E2024] text-[#FFFFFF] font-medium hover:opacity-90 transition cursor-pointer"
                          >
                            + 新建任务
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                ) : (
                  messages.map((msg) => {
                    const isHuman = msg.senderKind === "human";
                    const linkedTask = resolveLinkedTask(msg);
                    const linkedAssignee = linkedTask?.assigneeId
                      ? agentById.get(linkedTask.assigneeId) ?? null
                      : null;
                    const senderAgent =
                      msg.senderKind === "agent" ? agentById.get(msg.senderId) ?? null : null;
                    const engineLabel = msg.senderEngine || senderAgent?.engine || null;
                    const modelLabel = senderAgent?.model || null;
                    const handleLabel = msg.senderHandle || senderAgent?.handle || null;
                    const timeStr = formatMessageTime(msg.createdAt);

                    return (
                      <article
                        key={msg.seq}
                        className={`group rounded-[16px] px-[18px] py-[15px] border transition ${
                          isHuman
                            ? "bg-[#FFFFFF] border-[#ECEEF2] shadow-[0_2px_10px_rgba(15,23,42,0.03)] hover:border-[#DDE1E8]"
                            : "bg-[#F7F8FA] border-[#ECEEF2] hover:border-[#DDE1E8]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap mb-1.5">
                          <div className="flex items-center gap-2 flex-wrap min-w-0">
                            <span
                              className={`w-6 h-6 rounded-full inline-flex items-center justify-center text-[11px] font-semibold shrink-0 select-none ${
                                isHuman
                                  ? "bg-[#1E2024] text-[#FFFFFF]"
                                  : "bg-[#FFFFFF] border border-[#DDE1E8] text-[#1E2024]"
                              }`}
                            >
                              {getSenderBadgeChar(msg)}
                            </span>

                            <span className="font-semibold text-[13px] text-[#1E2024] truncate">
                              {isHuman
                                ? `${msg.senderName || "你"}`
                                : msg.senderName || msg.senderId}
                            </span>

                            {handleLabel && (
                              <span className="font-mono text-[11.5px] text-[#7C828D]">
                                @{handleLabel}
                              </span>
                            )}

                            {isHuman ? (
                              <span className="font-mono text-[10.5px] px-2 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] text-[#7C828D]">
                                local-owner
                              </span>
                            ) : engineLabel ? (
                              <span className="font-mono text-[10.5px] px-2 py-0.5 rounded-full bg-[#FFFFFF] border border-[#ECEEF2] text-[#7C828D]">
                                {modelLabel ? `${engineLabel} · ${modelLabel}` : engineLabel}
                              </span>
                            ) : null}

                            {msg.hops > 0 && (
                              <span className="font-mono text-[10.5px] px-2 py-0.5 rounded-full bg-[#FFFFFF] border border-[#ECEEF2] text-[#7C828D]">
                                hops {msg.hops}/4
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {!linkedTask && !isAssistantRoom && (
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
                                className="opacity-0 group-hover:opacity-100 focus:opacity-100 px-2.5 py-0.5 rounded-full bg-[#FFFFFF] border border-[#DDE1E8] text-[10.5px] text-[#4A4F59] hover:text-[#1E2024] transition cursor-pointer"
                              >
                                + 转为任务
                              </button>
                            )}
                            <span className="font-mono text-[11px] text-[#A2A8B4]">
                              seq #{msg.seq}
                              {timeStr ? ` · ${timeStr}` : ""}
                            </span>
                          </div>
                        </div>

                        <MessageContent content={msg.content} />

                        {linkedTask && (
                          <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => onSelectTask(linkedTask.id)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-mono text-[11px] border transition cursor-pointer max-w-full ${
                                focusedTask?.id === linkedTask.id
                                  ? "bg-[#1E2024] text-[#FFFFFF] border-[#1E2024]"
                                  : "bg-[#FFFFFF] text-[#1E2024] border-[#DDE1E8] hover:bg-[#1E2024] hover:text-[#FFFFFF] hover:border-[#1E2024]"
                              }`}
                            >
                              <span>
                                关联任务 #{linkedTask.number} · {taskStatusLabel(linkedTask.status)}
                              </span>
                              <span className="font-sans truncate max-w-[260px] opacity-85">
                                · {linkedTask.title}
                              </span>
                              {linkedAssignee && (
                                <span className="opacity-75">@{linkedAssignee.handle}</span>
                              )}
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            </div>

            {/* Gentle Floating Frosted Pill Composer */}
            <div className="absolute left-5 right-5 bottom-4 pointer-events-none z-20">
              <div className="max-w-[820px] mx-auto pointer-events-auto space-y-1.5">
                {/* Compact Error / Working Hint on Narrow Screens */}
                {errorMembers.map((ag) => (
                  <div
                    key={`err-${ag.id}`}
                    className="px-3.5 py-1.5 rounded-full bg-[#FFFFFF]/95 border border-[#DDE1E8] text-[11px] font-mono text-[#B91C1C] truncate shadow-xs"
                  >
                    {ag.name} (@{ag.handle}) 执行异常 · {ag.lastError}
                  </div>
                ))}

                {workingMembers.length > 0 && (
                  <div className="lg:hidden px-3.5 py-1.5 rounded-full bg-[#FFFFFF]/95 border border-[#ECEEF2] flex items-center justify-between gap-2 text-[11px] font-mono text-[#4A4F59]">
                    <span className="flex items-center gap-2 truncate">
                      <span className="w-1.5 h-1.5 rounded-full bg-[#1E2024] raft-working-dot shrink-0" />
                      <span className="truncate">
                        {workingMembers[0]!.name} 正在执行 ·{" "}
                        {workingMembers[0]!.activityDetail || "思考中…"}
                      </span>
                    </span>
                    {onStopAgent && (
                      <button
                        type="button"
                        onClick={() => void onStopAgent(workingMembers[0]!.id)}
                        className="px-2 py-0.5 rounded-full bg-[#F1F3F6] text-[#1E2024] shrink-0 cursor-pointer"
                      >
                        停止
                      </button>
                    )}
                  </div>
                )}

                <div className="nordic-float-composer px-3.5 py-2.5 relative">
                  {/* @Mention Autocomplete Popover */}
                  {mentionQuery !== null && mentionCandidates.length > 0 && (
                    <div className="absolute bottom-[calc(100%+8px)] left-3 w-64 rounded-[14px] bg-[#FFFFFF] border border-[#DDE1E8] shadow-[0_8px_26px_rgba(15,23,42,0.08)] p-1.5 z-30 text-xs">
                      {mentionCandidates.map((ag, idx) => (
                        <button
                          key={ag.id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applyMentionCandidate(ag);
                          }}
                          className={`w-full px-2.5 py-1.5 rounded-[9px] text-left flex items-center justify-between cursor-pointer ${
                            idx === mentionActiveIdx
                              ? "bg-[#F1F3F6] font-semibold text-[#1E2024]"
                              : "text-[#4A4F59] hover:bg-[#F7F8FA]"
                          }`}
                        >
                          <span>
                            {ag.name}{" "}
                            <span className="font-mono font-normal text-[11px] text-[#7C828D] ml-1">
                              @{ag.handle}
                            </span>
                          </span>
                          <span className="font-mono text-[10.5px] text-[#7C828D]">
                            {ag.engine}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Top Helper Row: @Agent Chips + Task Link Selector */}
                  <div className="flex items-center justify-between gap-2 flex-wrap mb-1.5">
                    <div className="flex items-center gap-1 flex-wrap">
                      {mentionPool.map((ag) => (
                        <button
                          key={ag.id}
                          type="button"
                          onClick={() => insertChipMention(ag)}
                          title={`点击插入 @${ag.handle}`}
                          className="px-2.5 py-0.5 rounded-full bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] font-mono text-[10.5px] text-[#7C828D] hover:text-[#1E2024] transition cursor-pointer"
                        >
                          @{ag.handle}
                          {ag.name.toLowerCase() !== ag.handle ? ` ${ag.name}` : ""}
                        </button>
                      ))}
                    </div>

                    {!isAssistantRoom && (
                      <div className="flex items-center gap-2 shrink-0 text-[11px] text-[#7C828D]">
                        {tasks.length > 0 && (
                          <label className="inline-flex items-center gap-1.5">
                            <span>关联任务</span>
                            <div className="relative">
                              <select
                                value={composeTaskId}
                                onChange={(e) => setComposeTaskId(e.target.value)}
                                className="appearance-none pl-2.5 pr-5 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[10.5px] text-[#4A4F59] hover:text-[#1E2024] outline-none cursor-pointer max-w-[160px] truncate"
                              >
                                <option value="">无关联</option>
                                {tasks.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    #{t.number} {t.title}
                                  </option>
                                ))}
                              </select>
                              <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[#7C828D]">
                                <ChevronDownIcon className="w-2.5 h-2.5" />
                              </span>
                            </div>
                          </label>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            openNewTaskModal({
                              initialTitle: draft.trim() ? deriveTaskTitleFromText(draft) : "",
                              fromComposer: Boolean(draft.trim()),
                              composerRawText: draft,
                            })
                          }
                          className="px-2.5 py-0.5 rounded-full bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#ECEEF2] text-[#4A4F59] hover:text-[#1E2024] transition cursor-pointer"
                        >
                          + 转为任务
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Main Input + Pill Send Button */}
                  <div className="flex items-center gap-2.5">
                    <textarea
                      ref={textareaRef}
                      rows={1}
                      value={draft}
                      onChange={(e) =>
                        updateDraftWithMentionCheck(e.target.value, e.target.selectionStart)
                      }
                      onKeyDown={(e) => {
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
                            const chosen =
                              mentionCandidates[mentionActiveIdx] ?? mentionCandidates[0];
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
                      placeholder={`向 #${channel.name} 发送消息（输入 @ 提及队友，Enter 发送）…`}
                      className="flex-1 bg-transparent text-[13px] leading-relaxed text-[#1E2024] placeholder:text-[#A2A8B4] outline-none resize-none max-h-[112px] py-1"
                    />

                    <button
                      type="button"
                      disabled={!draft.trim() || sending}
                      onClick={() => void handleSend()}
                      className="h-[34px] px-4 rounded-full bg-[#1E2024] text-[#FFFFFF] hover:opacity-90 disabled:opacity-35 text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition cursor-pointer"
                    >
                      <span>{sending ? "发送中" : "发送"}</span>
                      {!sending && <ArrowRightIcon className="w-3 h-3" />}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        ) : (
          /* =================================================================== */
          /* SUBVIEW 2: NORDIC 3-COLUMN TASK BOARD                               */
          /* =================================================================== */
          <div className="flex-1 min-h-0 overflow-y-auto px-5 sm:px-6 py-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="text-xs text-[#7C828D]">
                点击任意任务卡片可在右侧伴侣岛查看实时{" "}
                <span className="font-mono text-[#1E2024]">OAR read / edit / bash</span> 执行轨迹
              </div>
              <button
                type="button"
                onClick={() => openNewTaskModal()}
                className="px-3.5 py-1.5 rounded-full bg-[#1E2024] text-[#FFFFFF] text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition cursor-pointer shrink-0"
              >
                <PlusIcon className="w-3.5 h-3.5" />
                <span>新建任务</span>
              </button>
            </div>

            {tasks.length === 0 ? (
              <div className="py-16 rounded-[18px] bg-[#F7F8FA] border border-[#ECEEF2] text-center space-y-3 text-xs text-[#7C828D]">
                <div>当前频道暂无任务</div>
                <button
                  type="button"
                  onClick={() => openNewTaskModal()}
                  className="px-4 py-2 rounded-full bg-[#1E2024] text-[#FFFFFF] font-medium hover:opacity-90 transition cursor-pointer"
                >
                  创建第一个任务
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 xl:grid-cols-3 gap-3 items-start">
                {[
                  { key: "doing" as const, title: "进行中 · DOING", items: doingTasks },
                  { key: "todo" as const, title: "待办 · TODO", items: todoTasks },
                  { key: "done" as const, title: "已完成 · DONE", items: doneTasks },
                ].map((col) => (
                  <div
                    key={col.key}
                    className="rounded-[16px] bg-[#F7F8FA] border border-[#ECEEF2] p-3 space-y-2.5"
                  >
                    <div className="px-1 pb-0.5 flex items-center justify-between text-xs font-semibold text-[#1E2024]">
                      <span>{col.title}</span>
                      <span className="px-2 py-0.5 rounded-full bg-[#FFFFFF] border border-[#ECEEF2] font-mono text-[10.5px] text-[#7C828D]">
                        {col.items.length}
                      </span>
                    </div>

                    {col.items.length === 0 ? (
                      <div className="py-6 text-center text-[11.5px] text-[#A2A8B4]">暂无任务</div>
                    ) : (
                      <div className="space-y-2">
                        {col.items.map((t) => {
                          const assignee = t.assigneeId ? agentById.get(t.assigneeId) ?? null : null;
                          const isFocused = focusedTask?.id === t.id;
                          const isDone = t.status === "done";

                          return (
                            <div
                              key={t.id}
                              onClick={() => onSelectTask(t.id)}
                              className={`rounded-[13px] bg-[#FFFFFF] border p-3 space-y-2 cursor-pointer transition ${
                                isFocused
                                  ? "border-[#1E2024] shadow-[0_4px_14px_rgba(15,23,42,0.05)]"
                                  : "border-[#ECEEF2] hover:border-[#DDE1E8]"
                              }`}
                            >
                              <div className="flex items-start gap-2">
                                <button
                                  type="button"
                                  title="点击流转状态 (待办 → 进行中 → 已完成)"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void onUpdateTask(t.id, { status: nextTaskStatus(t.status) });
                                  }}
                                  className="mt-0.5 p-0.5 -m-0.5 rounded-full hover:bg-[#F1F3F6] transition cursor-pointer shrink-0"
                                >
                                  <TaskStatusIcon status={t.status} />
                                </button>
                                <div
                                  className={`text-[12.5px] leading-snug flex-1 min-w-0 ${
                                    isDone
                                      ? "line-through text-[#7C828D]"
                                      : "font-medium text-[#1E2024]"
                                  }`}
                                >
                                  <span className="font-mono text-[11px] text-[#7C828D] mr-1.5">
                                    #{t.number}
                                  </span>
                                  {t.title}
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 pt-0.5 text-[10.5px] font-mono text-[#7C828D]">
                                <span className="px-2 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] truncate">
                                  {assignee ? `@${assignee.handle} · ${assignee.name}` : "未指派"}
                                </span>
                                {t.sourceSeq !== null && <span>seq #{t.sourceSeq}</span>}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* ===================================================================== */}
      {/* RIGHT COMPANION BENTO STACK (Live Pulse + Focused Task OAR Trace)     */}
      {/* ===================================================================== */}
      <TaskDrawer
        channel={channel}
        agents={agents}
        tasks={tasks}
        focusedTask={focusedTask}
        logs={taskLogs}
        logsLoading={taskLogsLoading}
        onSelectTask={(id) => onSelectTask(id)}
        onOpenTaskBoard={() => onChangeTab("tasks")}
        onOpenNewTask={() => openNewTaskModal()}
        onOpenEditChannel={onOpenEditChannel}
        onInspectAgentRole={(agentId) => onNavigateAgents(agentId)}
        onMentionAgent={insertChipMention}
        onStopAgent={onStopAgent}
        onUpdateTask={onUpdateTask}
      />

      {/* ===================================================================== */}
      {/* NORDIC DAYLIGHT NEW TASK MODAL                                        */}
      {/* ===================================================================== */}
      {newTaskModal.open && (
        <div
          onClick={() => setNewTaskModal((prev) => ({ ...prev, open: false }))}
          className="fixed inset-0 bg-[#1E2024]/20 backdrop-blur-[3px] flex items-center justify-center p-4 z-50"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmitNewTask}
            className="w-full max-w-sm rounded-[20px] bg-[#FFFFFF] border border-[#ECEEF2] p-5 space-y-4 text-xs shadow-[0_16px_42px_rgba(15,23,42,0.10)]"
          >
            <div className="flex items-center justify-between font-semibold text-[14px] text-[#1E2024]">
              <span>
                {newTaskModal.sourceSeq
                  ? `将消息 #${newTaskModal.sourceSeq} 转为任务`
                  : "新建协作任务"}
              </span>
              <button
                type="button"
                onClick={() => setNewTaskModal((prev) => ({ ...prev, open: false }))}
                className="p-1 rounded-full text-[#7C828D] hover:text-[#1E2024] hover:bg-[#F1F3F6] cursor-pointer"
              >
                <CloseIcon />
              </button>
            </div>

            <div>
              <label className="block text-[#7C828D] mb-1.5">任务标题</label>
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
                className="w-full px-3.5 py-2.5 rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] focus:bg-[#FFFFFF] focus:border-[#4A4F59] text-[#1E2024] outline-none transition"
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-[#7C828D] shrink-0">指派负责人</span>
              <div className="relative flex-1 max-w-[220px]">
                <select
                  value={newTaskModal.assigneeId}
                  onChange={(e) =>
                    setNewTaskModal((prev) => ({ ...prev, assigneeId: e.target.value }))
                  }
                  className="w-full appearance-none pl-3 pr-7 py-1.5 rounded-[10px] bg-[#F7F8FA] border border-[#ECEEF2] focus:border-[#4A4F59] font-mono text-[#1E2024] outline-none cursor-pointer"
                >
                  <option value="">未指派</option>
                  {(memberAgents.length > 0 ? memberAgents : agents).map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      @{ag.handle} · {ag.name} ({ag.engine})
                    </option>
                  ))}
                </select>
                <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#7C828D]">
                  <ChevronDownIcon />
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <span className="text-[#7C828D]">初始状态</span>
              <div className="inline-flex rounded-full bg-[#F1F3F6] p-0.5 gap-0.5">
                {(["todo", "doing"] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setNewTaskModal((prev) => ({ ...prev, status: st }))}
                    className={`px-3 py-1 rounded-full text-[11px] transition cursor-pointer ${
                      newTaskModal.status === st
                        ? "bg-[#FFFFFF] text-[#1E2024] font-semibold shadow-[0_1px_3px_rgba(15,23,42,0.07)]"
                        : "text-[#7C828D] hover:text-[#1E2024]"
                    }`}
                  >
                    {taskStatusLabel(st)}
                  </button>
                ))}
              </div>
            </div>

            {!newTaskModal.sourceSeq && (
              <label className="flex items-center justify-between gap-2 pt-0.5 text-[#4A4F59] cursor-pointer">
                <span>同步发送到群聊（附带关联任务胶囊）</span>
                <input
                  type="checkbox"
                  checked={newTaskModal.postToChat}
                  onChange={(e) =>
                    setNewTaskModal((prev) => ({ ...prev, postToChat: e.target.checked }))
                  }
                  className="accent-[#1E2024] w-3.5 h-3.5 cursor-pointer"
                />
              </label>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNewTaskModal((prev) => ({ ...prev, open: false }))}
                className="px-3.5 py-2 rounded-full bg-[#F1F3F6] hover:bg-[#E9ECF1] text-[#4A4F59] hover:text-[#1E2024] font-medium transition cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!newTaskModal.title.trim() || creatingTask}
                className="px-4 py-2 rounded-full bg-[#1E2024] text-[#FFFFFF] hover:opacity-90 disabled:opacity-40 font-medium transition cursor-pointer"
              >
                {creatingTask ? "创建中…" : "创建任务"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
