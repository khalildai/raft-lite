import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import type {
  AgentRecord,
  ChannelRecord,
  SearchHit,
  TaskRecord,
} from "../../../src/shared/types.ts";
import { AgentStatusDot, CloseIcon, SearchIcon, TaskStatusIcon } from "./Icons.tsx";

interface CommandPaletteProps {
  open: boolean;
  channels: ChannelRecord[];
  agents: AgentRecord[];
  onClose: () => void;
  onJumpChannel: (channelId: string, taskId?: string | null) => void;
  onJumpAgent: (agentId: string) => void;
  onJumpEngines: () => void;
}

type PaletteItem =
  | { key: string; kind: "channel"; channel: ChannelRecord }
  | { key: string; kind: "agent"; agent: AgentRecord }
  | { key: string; kind: "task"; task: TaskRecord }
  | { key: string; kind: "message"; hit: SearchHit }
  | { key: string; kind: "engines" };

export function CommandPalette({
  open,
  channels,
  agents,
  onClose,
  onJumpChannel,
  onJumpAgent,
  onJumpEngines,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [msgHits, setMsgHits] = useState<SearchHit[]>([]);
  const [taskHits, setTaskHits] = useState<TaskRecord[]>([]);
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setMsgHits([]);
      setTaskHits([]);
      setActiveIdx(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (!q) {
      setMsgHits([]);
      setTaskHits([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      api
        .search(q, 15)
        .then((res) => {
          if (cancelled) return;
          setMsgHits(res.messages);
          setTaskHits(res.tasks);
          setActiveIdx(0);
        })
        .catch(() => {
          if (!cancelled) {
            setMsgHits([]);
            setTaskHits([]);
          }
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 110);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [];

    const matchedChannels = channels.filter(
      (c) =>
        !q ||
        c.name.toLowerCase().includes(q) ||
        (c.isDirect && "助手 主助手 assistant".includes(q)),
    );
    for (const ch of matchedChannels) {
      list.push({ key: `ch-${ch.id}`, kind: "channel", channel: ch });
    }

    const matchedAgents = agents.filter(
      (a) =>
        !q ||
        a.name.toLowerCase().includes(q) ||
        a.handle.toLowerCase().includes(q) ||
        a.engine.toLowerCase().includes(q),
    );
    for (const ag of matchedAgents) {
      list.push({ key: `ag-${ag.id}`, kind: "agent", agent: ag });
    }

    for (const t of taskHits) {
      list.push({ key: `tsk-${t.id}`, kind: "task", task: t });
    }

    for (const h of msgHits) {
      list.push({ key: `msg-${h.seq}`, kind: "message", hit: h });
    }

    if (!q || "本地引擎 engines oar".includes(q)) {
      list.push({ key: "nav-engines", kind: "engines" });
    }

    return list;
  }, [query, channels, agents, taskHits, msgHits]);

  const executeItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    switch (item.kind) {
      case "channel":
        onJumpChannel(item.channel.id, null);
        break;
      case "agent":
        if (item.agent.isAssistant) {
          const asstCh = channels.find((c) => c.isDirect || c.name === "assistant");
          if (asstCh) {
            onJumpChannel(asstCh.id, null);
            return;
          }
        }
        onJumpAgent(item.agent.id);
        break;
      case "task":
        onJumpChannel(item.task.channelId, item.task.id);
        break;
      case "message":
        onJumpChannel(item.hit.channelId, item.hit.taskId ?? null);
        break;
      case "engines":
        onJumpEngines();
        break;
    }
  };

  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 bg-[#1E2024]/20 backdrop-blur-[4px] flex items-start justify-center pt-[12vh] p-4 z-50"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[540px] rounded-[20px] bg-[#FFFFFF] border border-[#ECEEF2] shadow-[0_20px_54px_rgba(15,23,42,0.12)] overflow-hidden text-xs"
      >
        {/* Search Input */}
        <div className="px-4 py-3.5 border-b border-[#ECEEF2] flex items-center gap-2.5 bg-[#F7F8FA]">
          <SearchIcon className="w-4 h-4 text-[#7C828D] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => (items.length > 0 ? (i + 1) % items.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) =>
                  items.length > 0 ? (i - 1 + items.length) % items.length : 0,
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                executeItem(items[activeIdx] ?? items[0]);
              }
            }}
            placeholder="SQLite FTS5 全文检索消息、任务，或跳转 #频道 / @成员…"
            className="flex-1 bg-transparent text-[13.5px] text-[#1E2024] placeholder:text-[#A2A8B4] outline-none"
          />
          {searching ? (
            <span className="font-mono text-[10.5px] text-[#7C828D]">检索中…</span>
          ) : (
            <kbd className="font-mono text-[10.5px] px-2 py-0.5 rounded-full bg-[#FFFFFF] border border-[#ECEEF2] text-[#7C828D]">
              ESC
            </kbd>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-full text-[#7C828D] hover:text-[#1E2024] hover:bg-[#ECEEF2] cursor-pointer"
          >
            <CloseIcon />
          </button>
        </div>

        {/* Results List */}
        <div className="max-h-[360px] overflow-y-auto p-2 space-y-0.5">
          {items.length === 0 ? (
            <div className="py-10 text-center text-[#7C828D]">未找到匹配的本机记录</div>
          ) : (
            items.map((item, idx) => {
              const active = idx === activeIdx;
              const baseCls = `w-full px-3 py-2.5 rounded-[12px] text-left flex items-center justify-between gap-3 transition cursor-pointer ${
                active
                  ? "bg-[#F1F3F6] text-[#1E2024]"
                  : "bg-[#FFFFFF] text-[#4A4F59] hover:bg-[#F7F8FA]"
              }`;

              if (item.kind === "channel") {
                const isAsst = item.channel.isDirect || item.channel.name === "assistant";
                return (
                  <button
                    key={item.key}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => executeItem(item)}
                    className={baseCls}
                  >
                    <span className="font-semibold text-[#1E2024] truncate">
                      {isAsst ? "● 全局主助手 (#assistant)" : `#${item.channel.name}`}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[10.5px] text-[#7C828D] shrink-0">
                      频道
                    </span>
                  </button>
                );
              }

              if (item.kind === "agent") {
                return (
                  <button
                    key={item.key}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => executeItem(item)}
                    className={baseCls}
                  >
                    <span className="flex items-center gap-2 min-w-0 truncate">
                      <AgentStatusDot status={item.agent.status} />
                      <span className="font-semibold text-[#1E2024]">{item.agent.name}</span>
                      <span className="font-mono text-[11px] text-[#7C828D]">
                        @{item.agent.handle} · {item.agent.engine}
                      </span>
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[10.5px] text-[#7C828D] shrink-0">
                      {item.agent.isAssistant ? "主助手" : "ROLE.md"}
                    </span>
                  </button>
                );
              }

              if (item.kind === "task") {
                return (
                  <button
                    key={item.key}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => executeItem(item)}
                    className={baseCls}
                  >
                    <span className="flex items-center gap-2 min-w-0 truncate">
                      <TaskStatusIcon status={item.task.status} />
                      <span className="font-mono text-[#7C828D]">#{item.task.number}</span>
                      <span className="font-semibold text-[#1E2024] truncate">
                        {item.task.title}
                      </span>
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[10.5px] text-[#7C828D] shrink-0">
                      #{item.task.channelName ?? "channel"}
                    </span>
                  </button>
                );
              }

              if (item.kind === "message") {
                return (
                  <button
                    key={item.key}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => executeItem(item)}
                    className={baseCls}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 text-[11px] font-mono text-[#7C828D]">
                        <span className="text-[#1E2024] font-sans font-semibold">
                          {item.hit.senderName}
                        </span>
                        <span>#{item.hit.channelName}</span>
                        <span>seq #{item.hit.seq}</span>
                      </div>
                      <div className="text-[#4A4F59] truncate">{item.hit.snippet}</div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[10.5px] text-[#7C828D] shrink-0">
                      消息
                    </span>
                  </button>
                );
              }

              return (
                <button
                  key={item.key}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => executeItem(item)}
                  className={baseCls}
                >
                  <span className="font-semibold text-[#1E2024]">本地引擎与密钥连接</span>
                  <span className="px-2 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[10.5px] text-[#7C828D] shrink-0">
                    OAR
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
