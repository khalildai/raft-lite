import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ASSISTANT_STARTER_BLUEPRINTS,
  deriveAssistantReceiptActions,
  parseHumanMessageContent,
  type AssistantReceiptAction,
} from "../../../src/shared/assistantCommands.ts";
import type {
  AgentRecord,
  ChannelRecord,
  EngineInfo,
  MessageRecord,
  TaskLogRecord,
  TaskRecord,
  TaskStatus,
} from "../../../src/shared/types.ts";
import {
  AssistantComposerDock,
  type ExternalCommandTrigger,
} from "./AssistantComposerDock.tsx";
import {
  ChevronDownIcon,
  CloseIcon,
  nextTaskStatus,
  taskStatusLabel,
} from "./Icons.tsx";
import { MessageContent } from "./MessageContent.tsx";
import { TaskDrawer } from "./TaskDrawer.tsx";

interface ChannelViewProps {
  channel: ChannelRecord;
  channels?: ChannelRecord[];
  agents: AgentRecord[];
  engines?: EngineInfo[];
  messages: MessageRecord[];
  tasks: TaskRecord[];
  selectedTaskId: string | null;
  taskLogs: TaskLogRecord[];
  taskLogsLoading: boolean;
  onOpenEditChannel: () => void;
  onJumpChannel?: (channelId: string) => void;
  onOpenAgentSettings?: (agentId?: string | null) => void;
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
}

function formatMessageTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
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
  channels = [],
  agents,
  engines = [],
  messages,
  tasks,
  selectedTaskId,
  taskLogs,
  taskLogsLoading,
  onOpenEditChannel,
  onJumpChannel,
  onOpenAgentSettings,
  onStopAgent,
  onResetAgentSession,
  onSelectTask,
  onSendMessage,
  onCreateTask,
  onUpdateTask,
}: ChannelViewProps) {
  const [tab, setTab] = useState<"chat" | "tasks">("chat");
  const [composerTrigger, setComposerTrigger] = useState<ExternalCommandTrigger | null>(null);
  const triggerNonceRef = useRef(0);

  const [newTaskModal, setNewTaskModal] = useState<NewTaskModalState>({
    open: false,
    title: "",
    assigneeId: "",
    status: "todo",
    sourceSeq: null,
  });
  const [creatingTask, setCreatingTask] = useState(false);

  const msgContainerRef = useRef<HTMLDivElement | null>(null);
  const prevChannelIdRef = useRef<string>(channel.id);
  const prevMsgCountRef = useRef<number>(messages.length);

  const triggerComposer = useCallback(
    (payload: Omit<ExternalCommandTrigger, "nonce">) => {
      triggerNonceRef.current += 1;
      setComposerTrigger({
        nonce: triggerNonceRef.current,
        ...payload,
      });
    },
    [],
  );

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

  const openTaskCount = useMemo(
    () => tasks.filter((t) => t.status !== "done").length,
    [tasks],
  );

  useEffect(() => {
    if (prevChannelIdRef.current !== channel.id) {
      prevChannelIdRef.current = channel.id;
      setTab("chat");
      requestAnimationFrame(() => {
        if (msgContainerRef.current) {
          msgContainerRef.current.scrollTop = msgContainerRef.current.scrollHeight;
        }
      });
    }
  }, [channel.id]);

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

  const globalAssistant = useMemo(
    () => agents.find((a) => a.isAssistant) ?? null,
    [agents],
  );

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

  const openNewTaskModal = (opts?: {
    initialTitle?: string;
    sourceSeq?: number | null;
    suggestedAssigneeId?: string | null;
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

      const announceContent = newTaskModal.sourceSeq
        ? null
        : assignee
          ? `@${assignee.handle} 请跟进任务：${cleanTitle}`
          : null;

      const created = await onCreateTask({
        title: cleanTitle,
        assigneeId: newTaskModal.assigneeId || null,
        sourceSeq: newTaskModal.sourceSeq,
        status: newTaskModal.status,
        announceContent,
      });

      setNewTaskModal((prev) => ({ ...prev, open: false }));
      onSelectTask(created.id);
    } finally {
      setCreatingTask(false);
    }
  };

  const doingTasks = useMemo(() => tasks.filter((t) => t.status === "doing"), [tasks]);
  const todoTasks = useMemo(() => tasks.filter((t) => t.status === "todo"), [tasks]);
  const doneTasks = useMemo(() => tasks.filter((t) => t.status === "done"), [tasks]);

  const nonEmptyTaskGroups = useMemo(
    () =>
      [
        { key: "doing" as const, title: "进行中", items: doingTasks },
        { key: "todo" as const, title: "待办", items: todoTasks },
        { key: "done" as const, title: "已完成", items: doneTasks },
      ].filter((g) => g.items.length > 0),
    [doingTasks, todoTasks, doneTasks],
  );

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

  const handleReceiptAction = (rec: AssistantReceiptAction) => {
    if (rec.kind === "jump-channel" && rec.channelId) {
      onJumpChannel?.(rec.channelId);
      return;
    }
    if (rec.kind === "open-agents") {
      onOpenAgentSettings?.(null);
      return;
    }
    if ((rec.kind === "guide-command" || rec.kind === "instant-command") && rec.cmd) {
      triggerComposer({
        action: "select-command",
        cmd: rec.cmd,
        presetSlots: rec.presetSlots,
      });
    }
  };

  const handleResetCurrentTargets = useCallback(async () => {
    if (!onResetAgentSession) return;
    const targets = isAssistantRoom
      ? primaryAssistant
        ? [primaryAssistant]
        : []
      : memberAgents.length > 0
        ? memberAgents
        : globalAssistant
          ? [globalAssistant]
          : [];
    if (targets.length > 0) {
      await Promise.all(targets.map((ag) => onResetAgentSession(ag.id)));
    }
  }, [globalAssistant, isAssistantRoom, memberAgents, onResetAgentSession, primaryAssistant]);

  return (
    <main className="flex-1 bg-[#FFFFFF] flex min-w-0 min-h-0 overflow-hidden">
      <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#FFFFFF]">
        {/* 44px Pure White Header with 1px bottom hairline */}
        <header className="h-[44px] shrink-0 px-7 border-b border-[#EAEAEF] flex items-center justify-between gap-4 bg-[#FFFFFF]">
          {isAssistantRoom ? (
            <>
              <div className="flex items-baseline gap-2.5 min-w-0">
                <span className="font-medium text-[14px] tracking-[0.01em] text-[#18181A] shrink-0">
                  {primaryAssistant?.name || "助手"}
                </span>
                {primaryAssistant && (
                  <span className="text-[12px] text-[#8E8E96] truncate">
                    全局参谋 · {primaryAssistant.engine}
                    {primaryAssistant.model ? ` / ${primaryAssistant.model}` : ""}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => triggerComposer({ action: "toggle-slash-menu" })}
                  className="text-[12.5px] text-[#8E8E96] hover:text-[#18181A] transition cursor-pointer"
                >
                  / 命令目录
                </button>
                {primaryAssistant &&
                  onResetAgentSession &&
                  (messages.length > 0 || Boolean(primaryAssistant.sessionId)) && (
                    <>
                      <span className="text-[#EAEAEF] text-[12px]">/</span>
                      <button
                        type="button"
                        onClick={() => triggerComposer({ action: "open-clear-confirm" })}
                        className="text-[12.5px] text-[#8E8E96] hover:text-[#18181A] transition cursor-pointer"
                      >
                        重置上下文
                      </button>
                    </>
                  )}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-baseline gap-3 min-w-0">
                <span
                  title={channel.workdir || undefined}
                  className="font-medium text-[14px] tracking-[0.01em] text-[#18181A] truncate"
                >
                  # {channel.name}
                </span>
                <button
                  type="button"
                  onClick={onOpenEditChannel}
                  className="text-[12px] text-[#8E8E96] hover:text-[#18181A] transition cursor-pointer shrink-0"
                >
                  {channel.agentIds.length > 0 ? `${channel.agentIds.length} 成员` : "添加成员"}
                </button>
              </div>

              <div className="flex items-center gap-2.5 text-[13px] shrink-0">
                {tab === "tasks" && (
                  <>
                    <button
                      type="button"
                      onClick={() => openNewTaskModal()}
                      className="text-[#52525B] hover:text-[#18181A] transition cursor-pointer"
                    >
                      + 新建
                    </button>
                    <span className="text-[#EAEAEF] text-[12px]">/</span>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setTab("chat")}
                  className={`py-0.5 transition cursor-pointer ${
                    tab === "chat"
                      ? "text-[#18181A] font-medium"
                      : "text-[#8E8E96] hover:text-[#52525B]"
                  }`}
                >
                  对话
                </button>
                <span className="text-[#EAEAEF] text-[12px]">/</span>
                <button
                  type="button"
                  onClick={() => setTab("tasks")}
                  className={`py-0.5 transition cursor-pointer ${
                    tab === "tasks"
                      ? "text-[#18181A] font-medium"
                      : "text-[#8E8E96] hover:text-[#52525B]"
                  }`}
                >
                  任务{openTaskCount > 0 ? ` ${openTaskCount}` : ""}
                </button>
              </div>
            </>
          )}
        </header>

        {/* =================================================================== */}
        {/* 06 · 右侧短竖线提问 × 纯白无框回复                                   */}
        {/* =================================================================== */}
        {tab === "chat" || isAssistantRoom ? (
          <>
            <div
              ref={msgContainerRef}
              className="flex-1 min-h-0 overflow-y-auto px-7 pt-[22px] pb-3 bg-[#FFFFFF]"
            >
              <div className="max-w-[660px] mx-auto flex flex-col gap-[18px]">
                {messages.length === 0 ? (
                  isAssistantRoom ? (
                    <div className="pt-[52px] max-w-[520px] w-full mx-auto">
                      <div className="text-center mb-6">
                        <div className="font-medium text-[15.5px] text-[#18181A] mb-1.5">
                          所有团队、频道与任务，都可以直接交给助手搭建
                        </div>
                        <div className="text-[13.5px] text-[#8E8E96] leading-[1.6]">
                          点击下方任意起步配方，或直接在底部输入{" "}
                          <code className="font-mono text-[13px] text-[#18181A]">/</code>{" "}
                          调出快捷命令
                        </div>
                      </div>

                      <div className="border-t border-b border-[#EAEAEF] divide-y divide-[#EAEAEF]">
                        {ASSISTANT_STARTER_BLUEPRINTS.map((bp) => (
                          <button
                            key={bp.cmd}
                            type="button"
                            onClick={() =>
                              triggerComposer({
                                action: "select-command",
                                cmd: bp.cmd,
                              })
                            }
                            className="group w-full py-[13px] px-0.5 text-left flex items-baseline justify-between gap-4 cursor-pointer"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-[13.5px] text-[#52525B] group-hover:text-[#18181A] transition">
                                {bp.label}
                              </div>
                              <div className="text-[12.5px] text-[#8E8E96] mt-0.5">{bp.desc}</div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <span className="font-mono text-[11.5px] text-[#8E8E96]">
                                {bp.cmd}
                              </span>
                              <span className="text-[12.5px] text-[#8E8E96] group-hover:text-[#18181A] group-hover:translate-x-0.5 transition">
                                →
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="pt-16 text-center text-[13px] text-[#8E8E96]">
                      {memberAgents.length > 0
                        ? `输入 @ 点名成员（${memberAgents.map((a) => a.name).join("、")}）开始协作`
                        : "点击顶部「添加成员」勾选参与本频道的 Agent"}
                    </div>
                  )
                ) : (
                  messages.map((msg) => {
                    const isHuman = msg.senderKind === "human";
                    const linkedTask = resolveLinkedTask(msg);
                    const timeStr = formatMessageTime(msg.createdAt);

                    if (isHuman) {
                      const parsed = parseHumanMessageContent(msg.content);
                      const isQuietNote = parsed.kind === "note";
                      const effectiveBody =
                        isQuietNote ? parsed.body || "（空备注）" : parsed.body;

                      return (
                        <article
                          key={msg.seq}
                          className={`group max-w-[76%] w-fit ml-auto bg-transparent border-r-2 pr-[14px] ${
                            isQuietNote
                              ? "border-[#D4D4DC] text-[#52525B]"
                              : "border-[#18181A] text-[#18181A]"
                          }`}
                        >
                          <div className="flex items-baseline justify-end gap-2 mb-[3px] leading-[1.4]">
                            {!linkedTask && !isAssistantRoom && !isQuietNote && (
                              <button
                                type="button"
                                onClick={() =>
                                  openNewTaskModal({
                                    initialTitle: deriveTaskTitleFromText(effectiveBody),
                                    sourceSeq: msg.seq,
                                    suggestedAssigneeId: detectMentionedAgentId(
                                      effectiveBody,
                                      memberAgents,
                                    ),
                                  })
                                }
                                className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-[11.5px] text-[#8E8E96] hover:text-[#18181A] transition cursor-pointer mr-1"
                              >
                                转为任务
                              </button>
                            )}
                            <span
                              className={`font-medium text-[13px] ${
                                isQuietNote ? "text-[#52525B]" : "text-[#18181A]"
                              }`}
                            >
                              {isQuietNote ? "静默备注" : "我"}
                            </span>
                            {timeStr && (
                              <span className="text-[12px] text-[#8E8E96] tabular-nums">
                                {timeStr}
                              </span>
                            )}
                          </div>

                          {parsed.cmdTag && (
                            <div className="flex justify-end mb-[5px]">
                              <span className="font-mono text-[11px] text-[#52525B] bg-[#FAFAFC] border border-[#EAEAEF] px-1.5 py-[1px] rounded-[2px] inline-block">
                                {parsed.cmdTag}
                              </span>
                            </div>
                          )}

                          <MessageContent
                            content={effectiveBody}
                            channels={channels}
                            onJumpChannel={onJumpChannel}
                          />

                          {linkedTask && (
                            <div className="mt-1.5 text-right">
                              <button
                                type="button"
                                onClick={() => onSelectTask(linkedTask.id)}
                                className="text-[12.5px] text-[#8E8E96] hover:text-[#18181A] hover:underline underline-offset-[3px] transition cursor-pointer"
                              >
                                ↳ #{linkedTask.number} {linkedTask.title} ·{" "}
                                {taskStatusLabel(linkedTask.status)}
                              </button>
                            </div>
                          )}
                        </article>
                      );
                    }

                    const receipts =
                      isAssistantRoom && msg.senderKind === "agent"
                        ? deriveAssistantReceiptActions(msg.content, { channels, agents })
                        : [];

                    return (
                      <article
                        key={msg.seq}
                        className="group max-w-[90%] w-full mr-auto bg-transparent border-b border-[#EAEAEF] pb-[15px] text-[#18181A]"
                      >
                        <div className="flex items-baseline justify-between gap-3 mb-1 leading-[1.4]">
                          <div className="flex items-baseline gap-2 min-w-0">
                            <span className="font-medium text-[13px] text-[#18181A] truncate">
                              {msg.senderName || msg.senderId}
                            </span>
                            {timeStr && (
                              <span className="text-[12px] text-[#8E8E96] tabular-nums shrink-0">
                                {timeStr}
                              </span>
                            )}
                          </div>

                          {linkedTask ? (
                            <button
                              type="button"
                              onClick={() => onSelectTask(linkedTask.id)}
                              className="text-[12.5px] text-[#8E8E96] hover:text-[#18181A] hover:underline underline-offset-[3px] transition cursor-pointer text-right truncate max-w-[56%]"
                            >
                              ↳ #{linkedTask.number} {linkedTask.title} ·{" "}
                              {taskStatusLabel(linkedTask.status)}
                            </button>
                          ) : (
                            !isAssistantRoom && (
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
                                className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-[12px] text-[#8E8E96] hover:text-[#18181A] transition cursor-pointer shrink-0"
                              >
                                转为任务
                              </button>
                            )
                          )}
                        </div>

                        <MessageContent
                          content={msg.content}
                          channels={channels}
                          onJumpChannel={onJumpChannel}
                        />

                        {receipts.length > 0 && (
                          <div className="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[12.5px]">
                            {receipts.map((rec, idx) => (
                              <Fragment key={rec.key}>
                                {idx > 0 && (
                                  <span className="text-[#EAEAEF] select-none">·</span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleReceiptAction(rec)}
                                  className="text-[#52525B] hover:text-[#18181A] hover:underline underline-offset-[3px] transition cursor-pointer"
                                >
                                  {rec.label}
                                </button>
                              </Fragment>
                            ))}
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            </div>

            <AssistantComposerDock
              channel={channel}
              isAssistantRoom={isAssistantRoom}
              channels={channels}
              agents={agents}
              engines={engines}
              memberAgents={memberAgents}
              workingMembers={workingMembers}
              errorMembers={errorMembers}
              externalTrigger={composerTrigger}
              onSendMessage={(content) => onSendMessage(content)}
              onStopAgent={onStopAgent}
              onResetTargets={onResetAgentSession ? handleResetCurrentTargets : undefined}
              onOpenNewTaskModal={(initialTitle) => openNewTaskModal({ initialTitle })}
            />
          </>
        ) : (
          /* =================================================================== */
          /* FLAT 1PX LINE TASK LIST                                             */
          /* =================================================================== */
          <div className="flex-1 min-h-0 overflow-y-auto px-7 py-6 bg-[#FFFFFF]">
            <div className="max-w-[660px] mx-auto space-y-6">
              {tasks.length === 0 ? (
                <div className="pt-16 text-center space-y-3 text-[13px] text-[#8E8E96]">
                  <div>暂无任务</div>
                  <button
                    type="button"
                    onClick={() => openNewTaskModal()}
                    className="border border-[#18181A] px-3.5 py-1 text-[#18181A] hover:bg-[#FAFAFC] transition cursor-pointer"
                  >
                    新建任务
                  </button>
                </div>
              ) : (
                nonEmptyTaskGroups.map((group) => (
                  <section key={group.key}>
                    <div className="pb-2 border-b border-[#D4D4DC] text-[12.5px] text-[#8E8E96] tabular-nums">
                      {group.title} · {group.items.length}
                    </div>
                    <div className="divide-y divide-[#EAEAEF]">
                      {group.items.map((t) => {
                        const assignee = t.assigneeId ? agentById.get(t.assigneeId) ?? null : null;
                        const isSelected = selectedTaskId === t.id;
                        const isDone = t.status === "done";

                        return (
                          <div
                            key={t.id}
                            onClick={() => onSelectTask(t.id)}
                            className={`py-2.5 flex items-baseline justify-between gap-4 cursor-pointer transition ${
                              isSelected ? "font-medium" : ""
                            }`}
                          >
                            <div className="flex items-baseline gap-3 min-w-0">
                              <span className="font-mono text-[12px] text-[#8E8E96] w-8 shrink-0 tabular-nums">
                                #{t.number}
                              </span>
                              <span
                                className={`text-[14px] truncate ${
                                  isDone ? "line-through text-[#8E8E96]" : "text-[#18181A]"
                                }`}
                              >
                                {t.title}
                              </span>
                            </div>

                            <div className="flex items-baseline gap-3 shrink-0 text-[12.5px] text-[#8E8E96]">
                              {assignee && <span>{assignee.name}</span>}
                              <button
                                type="button"
                                title="点击切换状态"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void onUpdateTask(t.id, { status: nextTaskStatus(t.status) });
                                }}
                                className="hover:text-[#18181A] transition cursor-pointer"
                              >
                                {taskStatusLabel(t.status)}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* On-Demand Flat Right Task Panel */}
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

      {/* Minimal Flat New Task Modal */}
      {newTaskModal.open && (
        <div
          onClick={() => setNewTaskModal((prev) => ({ ...prev, open: false }))}
          className="fixed inset-0 bg-[#18181A]/15 flex items-center justify-center p-4 z-50"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmitNewTask}
            className="w-full max-w-sm bg-[#FFFFFF] border border-[#EAEAEF] p-5 space-y-4 text-[13px]"
          >
            <div className="flex items-center justify-between font-medium text-[14px] text-[#18181A] pb-2 border-b border-[#EAEAEF]">
              <span>新建任务</span>
              <button
                type="button"
                onClick={() => setNewTaskModal((prev) => ({ ...prev, open: false }))}
                className="text-[#8E8E96] hover:text-[#18181A] cursor-pointer"
              >
                <CloseIcon />
              </button>
            </div>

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
              placeholder="输入任务标题…"
              className="w-full px-3 py-2 bg-[#FFFFFF] border border-[#EAEAEF] focus:border-[#18181A] text-[13.5px] text-[#18181A] outline-none transition"
            />

            <div className="flex items-center justify-between gap-3">
              <span className="text-[#8E8E96] shrink-0">负责人</span>
              <div className="relative flex-1 max-w-[200px]">
                <select
                  value={newTaskModal.assigneeId}
                  onChange={(e) =>
                    setNewTaskModal((prev) => ({ ...prev, assigneeId: e.target.value }))
                  }
                  className="w-full appearance-none pl-2.5 pr-7 py-1.5 bg-[#FFFFFF] border border-[#EAEAEF] focus:border-[#18181A] text-[#18181A] outline-none cursor-pointer"
                >
                  <option value="">未指派</option>
                  {(memberAgents.length > 0 ? memberAgents : agents).map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      {ag.name} (@{ag.handle})
                    </option>
                  ))}
                </select>
                <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[#8E8E96]">
                  <ChevronDownIcon />
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-4 pt-2 border-t border-[#EAEAEF]">
              <button
                type="button"
                onClick={() => setNewTaskModal((prev) => ({ ...prev, open: false }))}
                className="text-[#8E8E96] hover:text-[#18181A] transition cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={!newTaskModal.title.trim() || creatingTask}
                className="font-medium text-[#18181A] disabled:opacity-35 transition cursor-pointer"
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
