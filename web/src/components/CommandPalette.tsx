import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import type {
  AgentRecord,
  ChannelRecord,
  SearchHit,
  TaskRecord,
} from "../../../src/shared/types.ts";
import { CloseIcon, SearchIcon, TaskStatusIcon } from "./Icons.tsx";

interface CommandPaletteProps {
  open: boolean;
  channels: ChannelRecord[];
  agents: AgentRecord[];
  onClose: () => void;
  onJumpChannel: (channelId: string, taskId?: string | null) => void;
  onJumpAgent: (agentId: string) => void;
  onJumpSettings: () => void;
}

type PaletteItem =
  | { key: string; kind: "channel"; channel: ChannelRecord }
  | { key: string; kind: "agent"; agent: AgentRecord }
  | { key: string; kind: "task"; task: TaskRecord }
  | { key: string; kind: "message"; hit: SearchHit }
  | { key: string; kind: "settings" };

export function CommandPalette({
  open,
  channels,
  agents,
  onClose,
  onJumpChannel,
  onJumpAgent,
  onJumpSettings,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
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
      return;
    }

    let cancelled = false;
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
        (c.isDirect && "助手 assistant".includes(q)),
    );
    for (const ch of matchedChannels) {
      list.push({ key: `ch-${ch.id}`, kind: "channel", channel: ch });
    }

    if (q) {
      const matchedAgents = agents.filter(
        (a) =>
          !a.isAssistant &&
          (a.name.toLowerCase().includes(q) || a.handle.toLowerCase().includes(q)),
      );
      for (const ag of matchedAgents) {
        list.push({ key: `ag-${ag.id}`, kind: "agent", agent: ag });
      }
    }

    for (const t of taskHits) {
      list.push({ key: `tsk-${t.id}`, kind: "task", task: t });
    }

    for (const h of msgHits) {
      list.push({ key: `msg-${h.seq}`, kind: "message", hit: h });
    }

    if (!q || "设置 引擎 成员 settings engines".includes(q)) {
      list.push({ key: "nav-settings", kind: "settings" });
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
        onJumpAgent(item.agent.id);
        break;
      case "task":
        onJumpChannel(item.task.channelId, item.task.id);
        break;
      case "message":
        onJumpChannel(item.hit.channelId, item.hit.taskId ?? null);
        break;
      case "settings":
        onJumpSettings();
        break;
    }
  };

  if (!open) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 bg-[#18191B]/20 backdrop-blur-[2px] flex items-start justify-center pt-[14vh] p-4 z-50"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[480px] rounded-2xl bg-[#FFFFFF] border border-[#ECEDF0] shadow-[0_20px_50px_rgba(15,23,42,0.12)] overflow-hidden text-xs"
      >
        <div className="px-4 py-3 border-b border-[#ECEDF0] flex items-center gap-2.5">
          <SearchIcon className="w-4 h-4 text-[#8A8F98] shrink-0" />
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
            placeholder="搜索消息、任务或频道…"
            className="flex-1 bg-transparent text-[13.5px] text-[#18191B] placeholder:text-[#8A8F98] outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-[#8A8F98] hover:text-[#18191B] cursor-pointer"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="max-h-[340px] overflow-y-auto p-1.5 space-y-0.5">
          {items.length === 0 ? (
            <div className="py-8 text-center text-[#8A8F98]">无匹配结果</div>
          ) : (
            items.map((item, idx) => {
              const active = idx === activeIdx;
              const baseCls = `w-full px-3 py-2 rounded-xl text-left flex items-center justify-between gap-3 transition cursor-pointer ${
                active
                  ? "bg-[#EFF1F5] text-[#18191B]"
                  : "text-[#52565E] hover:bg-[#F7F8FA]"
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
                    <span className="font-medium text-[#18191B] truncate">
                      {isAsst ? "助手" : `# ${item.channel.name}`}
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
                    <span className="font-medium text-[#18191B] truncate">
                      {item.agent.name}{" "}
                      <span className="font-mono text-[11px] text-[#8A8F98] font-normal ml-1">
                        @{item.agent.handle}
                      </span>
                    </span>
                    <span className="text-[11px] text-[#8A8F98] shrink-0">成员</span>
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
                      <span className="font-mono text-[#8A8F98]">#{item.task.number}</span>
                      <span className="font-medium text-[#18191B] truncate">
                        {item.task.title}
                      </span>
                    </span>
                    <span className="text-[11px] text-[#8A8F98] shrink-0">
                      #{item.task.channelName ?? ""}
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
                      <div className="text-[11px] text-[#8A8F98]">
                        <span className="text-[#18191B] font-medium mr-2">
                          {item.hit.senderName}
                        </span>
                        #{item.hit.channelName}
                      </div>
                      <div className="text-[#52565E] truncate">{item.hit.snippet}</div>
                    </div>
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
                  <span className="font-medium text-[#18191B]">设置</span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
