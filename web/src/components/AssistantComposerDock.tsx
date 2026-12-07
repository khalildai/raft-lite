import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ASSISTANT_PRESET_CHIPS,
  buildAvailableCommands,
  canSubmitGuidedCommand,
  composeCommandMessage,
  createInitialSlotValues,
  filterSlashCommands,
  type AssistantCommandSpec,
  type SlotValuesMap,
} from "../../../src/shared/assistantCommands.ts";
import type { AgentRecord, ChannelRecord, EngineInfo } from "../../../src/shared/types.ts";

export interface ExternalCommandTrigger {
  nonce: number; // incremented each time parent triggers a command/menu action
  action: "toggle-slash-menu" | "open-clear-confirm" | "select-command";
  cmd?: string;
  presetSlots?: Partial<SlotValuesMap>;
  initialDraft?: string;
}

export interface AssistantComposerDockProps {
  channel: ChannelRecord;
  isAssistantRoom: boolean;
  channels: ChannelRecord[];
  agents: AgentRecord[];
  engines: EngineInfo[];
  memberAgents: AgentRecord[];
  workingMembers: AgentRecord[];
  errorMembers: AgentRecord[];
  externalTrigger?: ExternalCommandTrigger | null;
  onSendMessage: (content: string) => Promise<void>;
  onStopAgent?: (agentId: string) => Promise<void>;
  onResetTargets?: () => Promise<void>;
  onOpenNewTaskModal?: (initialTitle?: string) => void;
}

const PRESET_STRIP_STORAGE_KEY = "raftlite:presetStripCollapsed";

function readInitialStripCollapsed(): boolean {
  try {
    const stored = window.localStorage.getItem(PRESET_STRIP_STORAGE_KEY);
    return stored === "1" || stored === "true";
  } catch {
    return false;
  }
}

export function AssistantComposerDock({
  channel,
  isAssistantRoom,
  channels,
  agents,
  engines,
  memberAgents,
  workingMembers,
  errorMembers,
  externalTrigger,
  onSendMessage,
  onStopAgent,
  onResetTargets,
  onOpenNewTaskModal,
}: AssistantComposerDockProps) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const [stripCollapsed, setStripCollapsed] = useState<boolean>(readInitialStripCollapsed);

  const [slashOpen, setSlashOpen] = useState(false);
  const [slashQuery, setSlashQuery] = useState("");
  const [slashActiveIdx, setSlashActiveIdx] = useState(0);

  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionAnchorIdx, setMentionAnchorIdx] = useState<number>(-1);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);

  const [activeCommand, setActiveCommand] = useState<AssistantCommandSpec | null>(null);
  const [slotValues, setSlotValues] = useState<SlotValuesMap>({});
  const [openSlotKey, setOpenSlotKey] = useState<string | null>(null);
  const [customSlotDraft, setCustomSlotDraft] = useState("");

  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const slashPopoverRef = useRef<HTMLDivElement | null>(null);
  const slashListRef = useRef<HTMLDivElement | null>(null);
  const slashTriggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const inlineSlashBtnRef = useRef<HTMLButtonElement | null>(null);
  const mentionPopoverRef = useRef<HTMLDivElement | null>(null);
  const slotsBarRef = useRef<HTMLDivElement | null>(null);

  const prevChannelIdRef = useRef<string>(channel.id);
  const lastHandledNonceRef = useRef<number | null>(null);
  const slashClosedByOutsideAtRef = useRef<number>(0);

  const availableCommands = useMemo(
    () =>
      buildAvailableCommands({
        isAssistantRoom,
        channels,
        agents,
        engines,
        currentChannel: channel,
      }),
    [isAssistantRoom, channels, agents, engines, channel],
  );

  const resolvedActiveCommand = useMemo(() => {
    if (!activeCommand) return null;
    return (
      availableCommands.find((c) => c.cmd === activeCommand.cmd && c.mode === "guided") ??
      activeCommand
    );
  }, [activeCommand, availableCommands]);

  const filteredCommands = useMemo(
    () => filterSlashCommands(availableCommands, slashQuery),
    [availableCommands, slashQuery],
  );

  const groupedCommands = useMemo(() => {
    const groups: Array<{
      group: string;
      items: Array<{ spec: AssistantCommandSpec; flatIndex: number }>;
    }> = [];
    filteredCommands.forEach((spec, flatIndex) => {
      const last = groups[groups.length - 1];
      if (last && last.group === spec.group) {
        last.items.push({ spec, flatIndex });
      } else {
        groups.push({ group: spec.group, items: [{ spec, flatIndex }] });
      }
    });
    return groups;
  }, [filteredCommands]);

  const globalAssistant = useMemo(
    () => agents.find((a) => a.isAssistant) ?? null,
    [agents],
  );

  const mentionPool = useMemo(() => {
    const base = isAssistantRoom
      ? [...agents]
      : memberAgents.length > 0
        ? [...memberAgents]
        : [...agents];
    if (globalAssistant && !base.some((a) => a.id === globalAssistant.id)) {
      base.push(globalAssistant);
    }
    return base;
  }, [isAssistantRoom, memberAgents, agents, globalAssistant]);

  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return mentionPool.filter(
      (a) => a.handle.toLowerCase().includes(q) || a.name.toLowerCase().includes(q),
    );
  }, [mentionQuery, mentionPool]);

  const focusTextarea = useCallback((caretToEnd = false) => {
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      if (caretToEnd) {
        const len = ta.value.length;
        ta.setSelectionRange(len, len);
      }
    });
  }, []);

  // Reset transient popovers & guided builder state when switching channels
  useEffect(() => {
    if (prevChannelIdRef.current !== channel.id) {
      prevChannelIdRef.current = channel.id;
      setSlashOpen(false);
      setSlashQuery("");
      setSlashActiveIdx(0);
      setMentionQuery(null);
      setMentionAnchorIdx(-1);
      setMentionActiveIdx(0);
      setActiveCommand(null);
      setSlotValues({});
      setOpenSlotKey(null);
      setCustomSlotDraft("");
      setConfirmClear(false);
    }
  }, [channel.id]);

  // Auto-resize textarea cleanly up to 132px
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(Math.max(ta.scrollHeight, 24), 132)}px`;
  }, [draft]);

  // Clamp slashActiveIdx when filtered list shrinks
  useEffect(() => {
    if (slashActiveIdx >= filteredCommands.length && filteredCommands.length > 0) {
      setSlashActiveIdx(filteredCommands.length - 1);
    }
  }, [filteredCommands.length, slashActiveIdx]);

  // Scroll active slash option into view on keyboard navigation
  useEffect(() => {
    if (!slashOpen || !slashListRef.current) return;
    const activeEl = slashListRef.current.querySelector<HTMLElement>(
      `[data-slash-idx="${slashActiveIdx}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [slashOpen, slashActiveIdx, filteredCommands.length]);

  const toggleStripCollapsed = () => {
    setStripCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(PRESET_STRIP_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage quota or private mode errors
      }
      return next;
    });
  };

  const toggleSlashMenu = useCallback(() => {
    setSlashOpen((prevOpen) => {
      const nextOpen = !prevOpen;
      setSlashQuery("");
      setSlashActiveIdx(0);
      setMentionQuery(null);
      setOpenSlotKey(null);
      setCustomSlotDraft("");

      setDraft((prevDraft) => {
        if (nextOpen && !resolvedActiveCommand && prevDraft === "") {
          return "/";
        }
        if (!nextOpen && prevDraft === "/") {
          return "";
        }
        return prevDraft;
      });

      return nextOpen;
    });
    focusTextarea(true);
  }, [resolvedActiveCommand, focusTextarea]);

  const selectCommand = useCallback(
    async (
      spec: AssistantCommandSpec,
      opts?: {
        presetSlots?: Partial<SlotValuesMap>;
        overrideDraft?: string;
        rawInputSnapshot?: string;
      },
    ) => {
      setSlashOpen(false);
      setSlashQuery("");
      setSlashActiveIdx(0);
      setMentionQuery(null);
      setOpenSlotKey(null);
      setCustomSlotDraft("");

      const rawText = opts?.rawInputSnapshot ?? draft;
      const slashPrefixMatch = /^\s*\/\S*(?:\s+([\s\S]*))?$/.exec(rawText);
      const remainingFromSlash = slashPrefixMatch ? (slashPrefixMatch[1] ?? "").trim() : "";

      if (spec.cmd === "/stop") {
        if (slashPrefixMatch) {
          setDraft("");
        }
        if (onStopAgent && workingMembers.length > 0) {
          await Promise.all(workingMembers.map((ag) => onStopAgent(ag.id)));
        }
        return;
      }

      if (spec.cmd === "/clear") {
        if (slashPrefixMatch) {
          setDraft("");
        }
        setActiveCommand(null);
        setSlotValues({});
        setConfirmClear(true);
        return;
      }

      if (!isAssistantRoom && spec.cmd === "/task") {
        const taskTitle = opts?.overrideDraft ?? remainingFromSlash;
        setDraft("");
        setActiveCommand(null);
        setSlotValues({});
        setConfirmClear(false);
        onOpenNewTaskModal?.(taskTitle || undefined);
        return;
      }

      if (spec.mode === "instant") {
        if (sending) return;
        setActiveCommand(null);
        setSlotValues({});
        setConfirmClear(false);
        if (slashPrefixMatch || opts?.overrideDraft !== undefined) {
          setDraft("");
        }
        const extraBody = opts?.overrideDraft ?? remainingFromSlash;
        const payload = composeCommandMessage(spec, {}, extraBody);
        setSending(true);
        try {
          await onSendMessage(payload);
        } finally {
          setSending(false);
        }
        return;
      }

      // Guided command mode
      setConfirmClear(false);
      setActiveCommand(spec);
      setSlotValues(createInitialSlotValues(spec, opts?.presetSlots));

      if (opts?.overrideDraft !== undefined) {
        setDraft(opts.overrideDraft);
      } else if (slashPrefixMatch) {
        setDraft(remainingFromSlash);
      }

      focusTextarea(true);
    },
    [
      draft,
      focusTextarea,
      isAssistantRoom,
      onOpenNewTaskModal,
      onSendMessage,
      onStopAgent,
      sending,
      workingMembers,
    ],
  );

  // Handle external command triggers from parent header / empty state / message receipts
  useEffect(() => {
    if (!externalTrigger) return;
    if (lastHandledNonceRef.current === externalTrigger.nonce) return;
    lastHandledNonceRef.current = externalTrigger.nonce;

    if (externalTrigger.action === "toggle-slash-menu") {
      if (!slashOpen && Date.now() - slashClosedByOutsideAtRef.current < 250) {
        focusTextarea(true);
        return;
      }
      toggleSlashMenu();
      return;
    }

    if (externalTrigger.action === "open-clear-confirm") {
      setSlashOpen(false);
      setSlashQuery("");
      setMentionQuery(null);
      setActiveCommand(null);
      setSlotValues({});
      setOpenSlotKey(null);
      setCustomSlotDraft("");
      setConfirmClear(true);
      return;
    }

    if (externalTrigger.action === "select-command") {
      const targetSpec = externalTrigger.cmd
        ? availableCommands.find((c) => c.cmd === externalTrigger.cmd)
        : undefined;
      if (targetSpec) {
        void selectCommand(targetSpec, {
          presetSlots: externalTrigger.presetSlots,
          overrideDraft: externalTrigger.initialDraft,
        });
      } else if (externalTrigger.initialDraft !== undefined) {
        setDraft(externalTrigger.initialDraft);
        focusTextarea(true);
      }
    }
  }, [availableCommands, externalTrigger, focusTextarea, selectCommand, slashOpen, toggleSlashMenu]);

  // Global Cmd+/ or Ctrl+/ shortcut to toggle slash command popover
  useEffect(() => {
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "/") {
        e.preventDefault();
        toggleSlashMenu();
      }
    };
    window.addEventListener("keydown", handleWindowKeyDown);
    return () => window.removeEventListener("keydown", handleWindowKeyDown);
  }, [toggleSlashMenu]);

  // Close open popovers / slot menus when clicking outside
  useEffect(() => {
    if (!slashOpen && openSlotKey === null && mentionQuery === null) return;

    const handleDocumentMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;

      if (openSlotKey !== null && !slotsBarRef.current?.contains(target)) {
        setOpenSlotKey(null);
        setCustomSlotDraft("");
      }

      if (
        slashOpen &&
        !slashPopoverRef.current?.contains(target) &&
        !slashTriggerBtnRef.current?.contains(target) &&
        !inlineSlashBtnRef.current?.contains(target)
      ) {
        slashClosedByOutsideAtRef.current = Date.now();
        setSlashOpen(false);
        setSlashQuery("");
        setDraft((prev) => (prev === "/" ? "" : prev));
      }

      if (
        mentionQuery !== null &&
        !mentionPopoverRef.current?.contains(target) &&
        !textareaRef.current?.contains(target)
      ) {
        setMentionQuery(null);
      }
    };

    document.addEventListener("mousedown", handleDocumentMouseDown);
    return () => document.removeEventListener("mousedown", handleDocumentMouseDown);
  }, [slashOpen, openSlotKey, mentionQuery]);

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

  const handleDraftChange = (value: string, caretPos: number | null) => {
    setDraft(value);

    if (caretPos === null) {
      setSlashOpen(false);
      setMentionQuery(null);
      return;
    }

    const beforeCaret = value.slice(0, caretPos);

    let nextSlashOpen = false;
    if (!resolvedActiveCommand) {
      const slashMatch = /^\/([^\s]*)$/.exec(beforeCaret);
      if (slashMatch) {
        nextSlashOpen = true;
        setSlashOpen(true);
        setSlashQuery(slashMatch[1] ?? "");
        setSlashActiveIdx(0);
      } else {
        setSlashOpen(false);
        setSlashQuery("");
      }
    } else {
      setSlashOpen(false);
      setSlashQuery("");
    }

    if (!nextSlashOpen) {
      const mentionMatch = /(?:^|\s)@([\p{L}\p{N}_-]*)$/u.exec(beforeCaret);
      if (mentionMatch) {
        const atPos = beforeCaret.lastIndexOf("@");
        setMentionAnchorIdx(atPos);
        setMentionQuery(mentionMatch[1] ?? "");
        setMentionActiveIdx(0);
      } else {
        setMentionQuery(null);
      }
    } else {
      setMentionQuery(null);
    }
  };

  const canSend = useMemo(() => {
    if (sending) return false;
    if (resolvedActiveCommand) {
      return canSubmitGuidedCommand(resolvedActiveCommand, draft);
    }
    const trimmed = draft.trim();
    return trimmed.length > 0 && trimmed !== "/";
  }, [sending, resolvedActiveCommand, draft]);

  const handleSubmit = async () => {
    if (!canSend || sending) return;

    const trimmed = draft.trim();

    // Direct typed slash command matching when no guided command is active
    if (!resolvedActiveCommand) {
      const directMatch = /^(\/[a-zA-Z][\w-]*)(?:\s+([\s\S]*))?$/.exec(trimmed);
      if (directMatch && directMatch[1]) {
        const cmdToken = directMatch[1].toLowerCase();
        const trailingText = (directMatch[2] ?? "").trim();
        const matchedSpec = availableCommands.find(
          (c) => c.cmd.toLowerCase() === cmdToken,
        );

        if (matchedSpec) {
          if (
            matchedSpec.mode === "control" ||
            matchedSpec.mode === "instant" ||
            trailingText.length === 0
          ) {
            await selectCommand(matchedSpec, { rawInputSnapshot: draft });
            return;
          }

          // Guided command typed inline with arguments (e.g., "/note 备忘" or "/search 鉴权")
          const initialSlots = createInitialSlotValues(matchedSpec);
          const payload = composeCommandMessage(matchedSpec, initialSlots, trailingText);
          setSending(true);
          setMentionQuery(null);
          setSlashOpen(false);
          try {
            await onSendMessage(payload);
            setDraft("");
          } finally {
            setSending(false);
          }
          return;
        }
      }
    }

    const payload = resolvedActiveCommand
      ? composeCommandMessage(resolvedActiveCommand, slotValues, draft)
      : trimmed;

    setSending(true);
    setMentionQuery(null);
    setSlashOpen(false);
    setOpenSlotKey(null);
    setCustomSlotDraft("");
    try {
      await onSendMessage(payload);
      setDraft("");
      setActiveCommand(null);
      setSlotValues({});
    } finally {
      setSending(false);
    }
  };

  const toggleMultiSlotValue = (slotKey: string, option: string, current: string[]) => {
    const next = current.includes(option)
      ? current.filter((item) => item !== option)
      : [...current, option];
    setSlotValues((prev) => ({ ...prev, [slotKey]: next }));
  };

  const handleConfirmClear = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await onResetTargets?.();
      setConfirmClear(false);
    } finally {
      setClearing(false);
    }
  };

  const placeholderText = resolvedActiveCommand?.placeholder
    ? resolvedActiveCommand.placeholder
    : isAssistantRoom
      ? "告诉助手想搭什么团队或管理什么，输入 / 调出快捷命令…"
      : "输入消息…";

  return (
    <div className="px-7 shrink-0 bg-[#FFFFFF]">
      <div className="max-w-[660px] mx-auto pt-2.5 pb-[20px] flex flex-col gap-2 relative">
        {/* Live Working Bar */}
        {workingMembers.map((ag) => (
          <div
            key={ag.id}
            className="flex items-center justify-between gap-3 text-[12px] text-[#8E8E96] py-0.5"
          >
            <span className="flex items-center gap-2 min-w-0 truncate">
              <span className="w-1.5 h-1.5 rounded-full bg-[#18181A] shrink-0 raft-working-dot" />
              <span className="truncate">
                {ag.name} 正在执行{ag.activityDetail ? ` · ${ag.activityDetail}` : "…"}
              </span>
            </span>
            {onStopAgent && (
              <button
                type="button"
                onClick={() => void onStopAgent(ag.id)}
                className="text-[12px] text-[#52525B] hover:text-[#18181A] shrink-0 transition cursor-pointer"
              >
                停止 (/stop)
              </button>
            )}
          </div>
        ))}

        {/* Error Lines */}
        {errorMembers.map((ag) => (
          <div key={`err-${ag.id}`} className="text-[12px] text-[#B91C1C] truncate">
            {ag.name}：{ag.lastError}
          </div>
        ))}

        {/* Inline /clear Confirmation Banner */}
        {confirmClear && (
          <div className="flex items-center justify-between gap-3 px-3 py-[7px] bg-[#FAFAFC] border border-[#EAEAEF] text-[12.5px] text-[#52525B]">
            <span className="min-w-0">
              {isAssistantRoom ? (
                <>
                  确认重置助手当前对话上下文？（持久记忆{" "}
                  <code className="font-mono text-[#18181A]">MEMORY.md</code> 将保留）
                </>
              ) : (
                <>
                  确认重置当前频道成员的会话上下文？（持久记忆{" "}
                  <code className="font-mono text-[#18181A]">MEMORY.md</code> 将保留）
                </>
              )}
            </span>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                disabled={clearing}
                onClick={() => setConfirmClear(false)}
                className="text-[12px] text-[#8E8E96] hover:text-[#18181A] disabled:opacity-40 transition cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleConfirmClear()}
                className="bg-[#18181A] border border-[#18181A] text-[#FFFFFF] text-[12px] px-2.5 py-0.5 rounded-[2px] hover:opacity-90 disabled:opacity-40 transition cursor-pointer"
              >
                确认重置
              </button>
            </div>
          </div>
        )}

        {/* L1 · Persistent Preset Quick Strip (Assistant Room Only) */}
        {isAssistantRoom && (
          <div className="flex items-center justify-between gap-2 min-h-[26px]">
            {!stripCollapsed ? (
              <div className="flex items-center gap-1.5 flex-wrap">
                {ASSISTANT_PRESET_CHIPS.map((chip) => {
                  const isActive = resolvedActiveCommand?.cmd === chip.cmd;
                  return (
                    <button
                      key={chip.cmd}
                      type="button"
                      onClick={() => {
                        const found = availableCommands.find((c) => c.cmd === chip.cmd);
                        if (!found) return;
                        if (resolvedActiveCommand?.cmd === found.cmd) {
                          setActiveCommand(null);
                          setSlotValues({});
                          setOpenSlotKey(null);
                          setCustomSlotDraft("");
                          focusTextarea();
                        } else {
                          void selectCommand(found);
                        }
                      }}
                      className={`group rounded-[2px] px-[9px] py-[3px] text-[12px] leading-[1.35] border inline-flex items-center gap-[5px] whitespace-nowrap transition cursor-pointer ${
                        isActive
                          ? "border-[#18181A] bg-[#FAFAFC] text-[#18181A] font-medium"
                          : "border-[#EAEAEF] bg-[#FFFFFF] text-[#52525B] hover:border-[#D4D4DC] hover:bg-[#FAFAFC] hover:text-[#18181A]"
                      }`}
                    >
                      {chip.showPlus && (
                        <span
                          className={`text-[12.5px] leading-none transition ${
                            isActive
                              ? "text-[#18181A]"
                              : "text-[#8E8E96] group-hover:text-[#18181A]"
                          }`}
                        >
                          +
                        </span>
                      )}
                      <span>{chip.label}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div />
            )}

            <div className="flex items-center gap-2 shrink-0 ml-auto">
              <button
                ref={slashTriggerBtnRef}
                type="button"
                title="打开命令面板 (/)"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleSlashMenu();
                }}
                className={`border rounded-[2px] px-1.5 py-0.5 text-[12px] inline-flex items-center gap-1 whitespace-nowrap transition cursor-pointer ${
                  slashOpen
                    ? "text-[#18181A] bg-[#FAFAFC] border-[#EAEAEF]"
                    : "text-[#8E8E96] bg-transparent border-transparent hover:text-[#18181A] hover:bg-[#FAFAFC] hover:border-[#EAEAEF]"
                }`}
              >
                <span className="font-mono text-[11px] border border-[#EAEAEF] bg-[#FAFAFC] text-[#52525B] px-1 rounded-[2px] leading-[1.45]">
                  /
                </span>
                <span>全部命令</span>
              </button>

              <button
                type="button"
                title={stripCollapsed ? "展开预设条" : "收起预设条"}
                onClick={toggleStripCollapsed}
                className="text-[11.5px] text-[#8E8E96] hover:text-[#18181A] px-0.5 py-0.5 transition cursor-pointer"
              >
                {stripCollapsed ? "展开快捷入口" : "收起"}
              </button>
            </div>
          </div>
        )}

        {/* Composer Anchor (Upward Popovers + L3 Unified Hairline Frame) */}
        <div className="relative">
          {/* L2 · Slash Command Popover */}
          {slashOpen && (
            <div
              ref={slashPopoverRef}
              role="listbox"
              aria-label="快捷命令"
              className="absolute bottom-[calc(100%+6px)] left-0 right-0 bg-[#FFFFFF] border border-[#EAEAEF] shadow-[0_10px_30px_rgba(24,24,26,0.06)] z-40 max-h-[328px] flex flex-col"
            >
              <div className="px-3 py-[7px] border-b border-[#EAEAEF] bg-[#FAFAFC] flex items-center justify-between text-[11.5px] text-[#8E8E96] shrink-0">
                <span>
                  {slashQuery
                    ? `匹配 "/${slashQuery}" · ${filteredCommands.length} 项`
                    : "快捷命令 · 输入关键词过滤，↑↓ 选择，Enter 确认"}
                </span>
                <span className="font-mono">Esc 关闭</span>
              </div>

              <div ref={slashListRef} className="overflow-y-auto py-1">
                {filteredCommands.length === 0 ? (
                  <div className="px-3 py-[18px] text-center text-[12px] text-[#8E8E96]">
                    未找到匹配命令，继续输入将作为普通消息发送
                  </div>
                ) : (
                  groupedCommands.map((group) => (
                    <div key={group.group}>
                      <div className="px-3 pt-[7px] pb-[3px] text-[11px] text-[#8E8E96] tracking-[0.03em]">
                        {group.group}
                      </div>
                      {group.items.map(({ spec, flatIndex }) => {
                        const isSelected = flatIndex === slashActiveIdx;
                        return (
                          <button
                            key={spec.cmd}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            data-slash-idx={flatIndex}
                            onMouseEnter={() => setSlashActiveIdx(flatIndex)}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              void selectCommand(spec);
                            }}
                            className={`w-full px-3 py-1.5 flex items-baseline justify-between gap-3 text-left transition cursor-pointer ${
                              isSelected ? "bg-[#FAFAFC]" : "hover:bg-[#FAFAFC]"
                            }`}
                          >
                            <div className="flex items-baseline gap-2.5 min-w-0 flex-1">
                              <span className="font-mono text-[12.5px] text-[#18181A] font-medium w-[82px] shrink-0">
                                {spec.cmd}
                              </span>
                              <span className="font-medium text-[12.8px] text-[#18181A] shrink-0">
                                {spec.title}
                              </span>
                              <span className="text-[12px] text-[#8E8E96] truncate">
                                {spec.desc}
                              </span>
                            </div>
                            <span
                              className={`text-[11px] shrink-0 tabular-nums ${
                                isSelected ? "text-[#52525B]" : "text-[#8E8E96]"
                              }`}
                            >
                              {spec.modeLabel}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* @Mention Popover */}
          {!slashOpen && mentionQuery !== null && mentionCandidates.length > 0 && (
            <div
              ref={mentionPopoverRef}
              role="listbox"
              aria-label="点名成员"
              className="absolute bottom-[calc(100%+6px)] left-0 w-60 bg-[#FFFFFF] border border-[#EAEAEF] shadow-[0_8px_20px_rgba(24,24,26,0.05)] py-1 z-41 text-[12.5px]"
            >
              {mentionCandidates.map((ag, idx) => {
                const isSelected = idx === mentionActiveIdx;
                return (
                  <button
                    key={ag.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setMentionActiveIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyMentionCandidate(ag);
                    }}
                    className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 cursor-pointer ${
                      isSelected
                        ? "bg-[#FAFAFC] font-medium text-[#18181A]"
                        : "text-[#52525B] hover:bg-[#FAFAFC] hover:text-[#18181A]"
                    }`}
                  >
                    <span className="truncate">{ag.name}</span>
                    <span className="font-mono text-[11.5px] text-[#8E8E96] shrink-0">
                      @{ag.handle}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* L3 · Unified 1px Hairline Composer Frame + Inline Guided Slots */}
          <div
            className={`border bg-[#FFFFFF] transition ${
              resolvedActiveCommand
                ? "border-[#18181A]"
                : "border-[#EAEAEF] focus-within:border-[#18181A]"
            }`}
          >
            {resolvedActiveCommand && (
              <>
                {/* Guided Command Header Bar */}
                <div className="bg-[#FAFAFC] border-b border-[#EAEAEF] px-3 py-1.5 flex items-center justify-between gap-3 text-[12px]">
                  <div className="flex items-baseline gap-2 min-w-0">
                    <span className="font-mono text-[12px] font-medium text-[#18181A] shrink-0">
                      {resolvedActiveCommand.cmd}
                    </span>
                    <span className="font-medium text-[12px] text-[#52525B] truncate">
                      {resolvedActiveCommand.title}
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0 text-[11.5px] text-[#8E8E96]">
                    <span>点击参数可调整 · Esc 退出</span>
                    <button
                      type="button"
                      title="退出命令模板"
                      onClick={() => {
                        setActiveCommand(null);
                        setSlotValues({});
                        setOpenSlotKey(null);
                        setCustomSlotDraft("");
                        focusTextarea();
                      }}
                      className="text-[13px] leading-none text-[#8E8E96] hover:text-[#18181A] px-0.5 transition cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                </div>

                {/* Inline Guided Slots Bar */}
                {resolvedActiveCommand.slots.length > 0 && (
                  <div
                    ref={slotsBarRef}
                    className="px-3 py-[7px] border-b border-[#EAEAEF] bg-[#FFFFFF] flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[12px]"
                  >
                    {resolvedActiveCommand.slots.map((slot) => {
                      if (slot.type === "multi") {
                        const rawVal = slotValues[slot.key];
                        const selectedList = Array.isArray(rawVal)
                          ? rawVal
                          : Array.isArray(slot.defaultValue)
                            ? slot.defaultValue
                            : [];
                        return (
                          <div
                            key={slot.key}
                            className="inline-flex items-center gap-[5px] flex-wrap"
                          >
                            <span className="text-[11.5px] text-[#8E8E96] select-none">
                              {slot.label}
                            </span>
                            <div className="inline-flex items-center gap-1 flex-wrap">
                              {slot.options.map((opt) => {
                                const checked = selectedList.includes(opt);
                                return (
                                  <button
                                    key={opt}
                                    type="button"
                                    onClick={() =>
                                      toggleMultiSlotValue(slot.key, opt, selectedList)
                                    }
                                    className={`border rounded-[2px] px-[7px] py-[1px] text-[11.5px] transition cursor-pointer ${
                                      slot.mono ? "font-mono" : ""
                                    } ${
                                      checked
                                        ? "border-[#18181A] bg-[#18181A] text-[#FFFFFF]"
                                        : "border-[#EAEAEF] bg-[#FFFFFF] text-[#8E8E96] hover:border-[#D4D4DC] hover:text-[#18181A]"
                                    }`}
                                  >
                                    {opt}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      }

                      const rawVal = slotValues[slot.key];
                      const currentVal =
                        typeof rawVal === "string"
                          ? rawVal
                          : typeof slot.defaultValue === "string"
                            ? slot.defaultValue
                            : (slot.options[0] ?? "");
                      const isOpen = openSlotKey === slot.key;
                      const displayOptions =
                        slot.type === "select-custom" &&
                        currentVal &&
                        !slot.options.includes(currentVal)
                          ? [currentVal, ...slot.options]
                          : slot.options;

                      return (
                        <div
                          key={slot.key}
                          className="relative inline-flex items-center gap-[5px]"
                        >
                          <span className="text-[11.5px] text-[#8E8E96] select-none">
                            {slot.label}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setOpenSlotKey((prev) => (prev === slot.key ? null : slot.key));
                              setCustomSlotDraft("");
                            }}
                            className={`border bg-[#FAFAFC] text-[#18181A] rounded-[2px] px-2 py-0.5 inline-flex items-center gap-[5px] transition cursor-pointer ${
                              slot.mono ? "font-mono text-[11.5px]" : "text-[12px]"
                            } ${
                              isOpen
                                ? "border-[#18181A]"
                                : "border-[#EAEAEF] hover:border-[#18181A]"
                            }`}
                          >
                            <span className="max-w-[220px] truncate">{currentVal}</span>
                            <span className="text-[9.5px] text-[#8E8E96]">▾</span>
                          </button>

                          {isOpen && (
                            <div className="absolute bottom-[calc(100%+5px)] left-0 min-w-[200px] max-w-[300px] bg-[#FFFFFF] border border-[#EAEAEF] shadow-[0_8px_24px_rgba(24,24,26,0.08)] py-1 z-45">
                              <div className="max-h-[210px] overflow-y-auto">
                                {displayOptions.map((opt) => {
                                  const chosen = opt === currentVal;
                                  return (
                                    <button
                                      key={opt}
                                      type="button"
                                      onClick={() => {
                                        setSlotValues((prev) => ({
                                          ...prev,
                                          [slot.key]: opt,
                                        }));
                                        setOpenSlotKey(null);
                                        setCustomSlotDraft("");
                                        focusTextarea();
                                      }}
                                      className={`w-full px-2.5 py-[5px] text-left text-[12px] flex items-center justify-between gap-2 transition cursor-pointer ${
                                        chosen
                                          ? "text-[#18181A] font-medium bg-[#FAFAFC]"
                                          : "text-[#52525B] hover:bg-[#FAFAFC] hover:text-[#18181A]"
                                      }`}
                                    >
                                      <span
                                        className={`truncate ${
                                          slot.mono ? "font-mono text-[11.5px]" : ""
                                        }`}
                                      >
                                        {opt}
                                      </span>
                                      {chosen && <span className="shrink-0">✓</span>}
                                    </button>
                                  );
                                })}
                              </div>

                              {slot.type === "select-custom" && (
                                <div className="px-2 pt-1.5 pb-1 border-t border-[#EAEAEF] flex items-center gap-1">
                                  <input
                                    type="text"
                                    value={customSlotDraft}
                                    onChange={(e) => setCustomSlotDraft(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        const val = customSlotDraft.trim();
                                        if (val) {
                                          setSlotValues((prev) => ({
                                            ...prev,
                                            [slot.key]: val,
                                          }));
                                        }
                                        setOpenSlotKey(null);
                                        setCustomSlotDraft("");
                                        focusTextarea();
                                      } else if (e.key === "Escape") {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setOpenSlotKey(null);
                                        setCustomSlotDraft("");
                                        focusTextarea();
                                      }
                                    }}
                                    placeholder={
                                      slot.customPlaceholder ?? "输入本地路径如 ~/app"
                                    }
                                    className="flex-1 min-w-0 border border-[#EAEAEF] focus:border-[#18181A] px-1.5 py-0.5 font-mono text-[11.5px] text-[#18181A] placeholder:text-[#8E8E96] outline-none rounded-[2px]"
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}

            {/* Main Composer Input Row */}
            <div className="px-3 py-[7px] flex items-end gap-2.5">
              <button
                ref={inlineSlashBtnRef}
                type="button"
                title="插入 / 命令"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleSlashMenu();
                }}
                className={`w-[22px] h-[22px] border bg-[#FAFAFC] font-mono text-[12px] rounded-[2px] inline-flex items-center justify-center shrink-0 mb-[1px] transition cursor-pointer ${
                  slashOpen
                    ? "border-[#18181A] text-[#18181A]"
                    : "border-[#EAEAEF] text-[#52525B] hover:border-[#18181A] hover:text-[#18181A]"
                }`}
              >
                /
              </button>

              <textarea
                ref={textareaRef}
                rows={1}
                value={draft}
                onChange={(e) => handleDraftChange(e.target.value, e.target.selectionStart)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) {
                    return;
                  }

                  // L2 Slash Command Popover navigation
                  if (slashOpen) {
                    if (e.key === "ArrowDown" && filteredCommands.length > 0) {
                      e.preventDefault();
                      setSlashActiveIdx((i) => (i + 1) % filteredCommands.length);
                      return;
                    }
                    if (e.key === "ArrowUp" && filteredCommands.length > 0) {
                      e.preventDefault();
                      setSlashActiveIdx(
                        (i) => (i - 1 + filteredCommands.length) % filteredCommands.length,
                      );
                      return;
                    }
                    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                      if (filteredCommands.length > 0) {
                        e.preventDefault();
                        const chosen =
                          filteredCommands[slashActiveIdx] ?? filteredCommands[0];
                        if (chosen) {
                          void selectCommand(chosen);
                        }
                        return;
                      }
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setSlashOpen(false);
                      setSlashQuery("");
                      if (draft === "/") {
                        setDraft("");
                      }
                      return;
                    }
                  }

                  // @Mention Popover navigation
                  if (!slashOpen && mentionQuery !== null && mentionCandidates.length > 0) {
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

                  // Guided mode Escape / empty Backspace exit
                  if (resolvedActiveCommand) {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      if (openSlotKey !== null) {
                        setOpenSlotKey(null);
                        setCustomSlotDraft("");
                      } else {
                        setActiveCommand(null);
                        setSlotValues({});
                      }
                      return;
                    }
                    if (e.key === "Backspace" && draft === "") {
                      e.preventDefault();
                      setActiveCommand(null);
                      setSlotValues({});
                      setOpenSlotKey(null);
                      setCustomSlotDraft("");
                      return;
                    }
                  }

                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder={placeholderText}
                aria-label="输入消息"
                className="flex-1 bg-transparent text-[14.5px] leading-[1.5] text-[#18181A] placeholder:text-[#8E8E96] outline-none resize-none max-h-[132px]"
              />

              <button
                type="button"
                disabled={!canSend || sending}
                onClick={() => void handleSubmit()}
                className="text-[13.5px] text-[#52525B] hover:text-[#18181A] hover:font-medium disabled:opacity-30 shrink-0 mb-[1px] transition cursor-pointer disabled:cursor-default"
              >
                发送
              </button>
            </div>
          </div>
        </div>

        {/* Subtle Bottom Footnote (Assistant Room or active guided command CLI hint) */}
        {(isAssistantRoom || Boolean(resolvedActiveCommand?.cliHint)) && (
          <div className="text-[11.5px] text-[#8E8E96] flex items-center justify-between gap-3 px-0.5">
            <span
              className={`truncate ${
                resolvedActiveCommand?.cliHint ? "font-mono text-[11px]" : ""
              }`}
            >
              {resolvedActiveCommand?.cliHint ??
                "支持 @点名成员 · / 调用平台管理命令 · Enter 发送"}
            </span>
            <span className="font-mono text-[11px] shrink-0">Shift+Enter 换行</span>
          </div>
        )}
      </div>
    </div>
  );
}
