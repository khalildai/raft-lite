import type { AgentRecord, ChannelRecord, EngineInfo } from "../../../src/shared/types.ts";
import { AgentStatusDot, PlusIcon, RaftGlyphIcon, SearchIcon } from "./Icons.tsx";

export type ActiveNav =
  | { kind: "onboarding" }
  | { kind: "channel"; channelId: string }
  | { kind: "new-channel" }
  | { kind: "edit-channel"; channelId: string }
  | { kind: "agents"; agentId: string | null }
  | { kind: "engines" };

interface SidebarProps {
  channels: ChannelRecord[];
  agents: AgentRecord[];
  engines: EngineInfo[];
  assistantChannelId: string | null;
  lastChannelId: string | null;
  openTaskCounts: Record<string, number>;
  activeNav: ActiveNav;
  sseConnected: boolean;
  onSelectChannel: (channelId: string) => void;
  onNewChannel: () => void;
  onOpenEngines: () => void;
  onOpenSearch: () => void;
}

export function Sidebar({
  channels,
  agents,
  engines,
  assistantChannelId,
  lastChannelId,
  openTaskCounts,
  activeNav,
  sseConnected,
  onSelectChannel,
  onNewChannel,
  onOpenEngines,
  onOpenSearch,
}: SidebarProps) {
  const readyCount = engines.filter((e) => e.available && e.authenticated).length;
  const assistant = agents.find((a) => a.isAssistant) ?? null;
  const projectChannels = channels.filter((c) => !c.isDirect && c.name !== "assistant");
  const agentById = new Map(agents.map((a) => [a.id, a]));

  const currentFocusChannelId =
    activeNav.kind === "channel" || activeNav.kind === "edit-channel"
      ? activeNav.channelId
      : lastChannelId;

  const isAssistantActive =
    Boolean(assistantChannelId) &&
    activeNav.kind === "channel" &&
    activeNav.channelId === assistantChannelId;

  return (
    <aside className="w-[228px] shrink-0 nordic-island p-[14px] flex flex-col justify-between text-[13px] select-none">
      <div className="space-y-3 overflow-y-auto no-scrollbar flex-1 min-h-0">
        {/* Brand Row */}
        <div className="flex items-center justify-between px-1 pt-0.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-[26px] h-[26px] rounded-[9px] bg-[#1E2024] text-[#FFFFFF] flex items-center justify-center shrink-0">
              <RaftGlyphIcon className="w-3.5 h-3.5" />
            </span>
            <div className="min-w-0 leading-tight">
              <div className="font-semibold text-[14px] tracking-tight text-[#1E2024] truncate">
                raft-lite
              </div>
              <div className="text-[10.5px] text-[#7C828D] truncate">本地多 Agent 工作台</div>
            </div>
          </div>
          <span
            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
              sseConnected ? "bg-[#1E2024]/70" : "bg-[#A2A8B4]/50"
            }`}
            title={sseConnected ? "实时事件流已连接（支持断线自动回放）" : "实时事件流重连中"}
          />
        </div>

        {/* Soft Search Pill (⌘K) */}
        <button
          type="button"
          onClick={onOpenSearch}
          className="w-full px-3 py-2 rounded-[12px] border border-[#ECEEF2] bg-[#F7F8FA] hover:bg-[#F1F3F6] hover:border-[#DDE1E8] flex items-center justify-between text-xs text-[#7C828D] hover:text-[#1E2024] transition cursor-pointer"
        >
          <span className="flex items-center gap-2 truncate">
            <SearchIcon className="w-3.5 h-3.5 shrink-0" />
            <span>搜索记录…</span>
          </span>
          <kbd className="font-mono text-[10.5px] px-1.5 py-0.5 rounded-[6px] bg-[#FFFFFF] border border-[#ECEEF2] text-[#4A4F59]">
            ⌘K
          </kbd>
        </button>

        {/* Pinned Chief Assistant Card */}
        {assistant && assistantChannelId && (
          <button
            type="button"
            onClick={() => onSelectChannel(assistantChannelId)}
            className={`w-full text-left px-3 py-2.5 rounded-[14px] border transition flex flex-col gap-1 cursor-pointer ${
              isAssistantActive
                ? "bg-[#1E2024] text-[#FFFFFF] border-[#1E2024] shadow-[0_6px_16px_rgba(30,32,36,0.14)]"
                : "bg-[#F7F8FA] text-[#1E2024] border-[#ECEEF2] hover:bg-[#F1F3F6] hover:border-[#DDE1E8]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[12.5px] flex items-center gap-1.5 truncate">
                <AgentStatusDot status={assistant.status} inverted={isAssistantActive} />
                <span className="truncate">#{channels.find((c) => c.id === assistantChannelId)?.name ?? "assistant"}</span>
              </span>
              <span
                className={`text-[10px] px-2 py-0.5 rounded-full shrink-0 ${
                  isAssistantActive
                    ? "bg-[#FFFFFF]/15 text-[#FFFFFF]"
                    : "bg-[#FFFFFF] text-[#4A4F59] border border-[#ECEEF2]"
                }`}
              >
                {assistant.name || "主助手"}
              </span>
            </div>
            <div
              className={`text-[10.5px] font-mono truncate ${
                isAssistantActive ? "text-[#FFFFFF]/72" : "text-[#7C828D]"
              }`}
            >
              直连全局编组 · {assistant.engine}
            </div>
          </button>
        )}

        {/* Project Channels Section */}
        <div className="pt-1 space-y-1.5">
          <div className="px-1.5 flex items-center justify-between text-[10.5px] font-semibold tracking-wider uppercase text-[#A2A8B4]">
            <span>项目频道 · CHANNELS</span>
            <button
              type="button"
              onClick={onNewChannel}
              title="新建项目频道"
              className="p-1 rounded-full text-[#7C828D] hover:bg-[#F1F3F6] hover:text-[#1E2024] transition cursor-pointer"
            >
              <PlusIcon className="w-3.5 h-3.5" />
            </button>
          </div>

          {projectChannels.length === 0 ? (
            <div className="px-2.5 py-3 rounded-[13px] bg-[#F7F8FA] border border-[#ECEEF2] text-[11.5px] text-[#7C828D] leading-relaxed">
              跟主助手对话或点击右上角「+」即可创建项目频道
            </div>
          ) : (
            <div className="space-y-1">
              {projectChannels.map((ch) => {
                const isActive =
                  (activeNav.kind === "channel" || activeNav.kind === "edit-channel") &&
                  activeNav.channelId === ch.id;
                const isSubtleCurrent = !isActive && currentFocusChannelId === ch.id;
                const openCount = openTaskCounts[ch.id] ?? 0;
                const memberHandles = ch.agentIds
                  .map((id) => agentById.get(id))
                  .filter((a): a is AgentRecord => Boolean(a))
                  .map((a) => `@${a.handle}`)
                  .join(" ");
                const subLine = [ch.workdir, memberHandles].filter(Boolean).join(" · ");

                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => onSelectChannel(ch.id)}
                    className={`w-full text-left px-3 py-2.5 rounded-[13px] border transition flex flex-col gap-0.5 cursor-pointer ${
                      isActive
                        ? "bg-[#F1F3F6] border-[#DDE1E8] text-[#1E2024]"
                        : isSubtleCurrent
                          ? "bg-[#F7F8FA] border-[#ECEEF2] text-[#1E2024]"
                          : "border-transparent text-[#4A4F59] hover:bg-[#F7F8FA] hover:text-[#1E2024]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[13px] text-[#1E2024] truncate">
                        <span className="text-[#7C828D] font-mono mr-0.5">#</span>
                        {ch.name}
                      </span>
                      <span
                        title={`未完成任务: ${openCount}`}
                        className={`min-w-[20px] h-[19px] px-1.5 rounded-full font-mono text-[10.5px] inline-flex items-center justify-center shrink-0 border ${
                          openCount > 0
                            ? "bg-[#1E2024] text-[#FFFFFF] border-[#1E2024]"
                            : "bg-[#F7F8FA] text-[#7C828D] border-[#ECEEF2]"
                        }`}
                      >
                        {openCount}
                      </span>
                    </div>
                    {subLine && (
                      <div className="font-mono text-[10.5px] text-[#7C828D] truncate">
                        {subLine}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Soft Bottom Engine & Local-Only Capsule */}
      <button
        type="button"
        onClick={onOpenEngines}
        title="零云端、零账号，本机环回隔离 127.0.0.1，数据保存在 ~/.raftlite"
        className={`mt-2.5 w-full px-3 py-2.5 rounded-[14px] border flex items-center justify-between gap-2 text-left transition cursor-pointer ${
          activeNav.kind === "engines"
            ? "bg-[#1E2024] text-[#FFFFFF] border-[#1E2024]"
            : "bg-[#F7F8FA] text-[#1E2024] border-[#ECEEF2] hover:bg-[#F1F3F6] hover:border-[#DDE1E8]"
        }`}
      >
        <span className="flex items-center gap-2 min-w-0 truncate text-[11.5px] font-medium">
          <span
            className={`w-[7px] h-[7px] rounded-full shrink-0 ${
              activeNav.kind === "engines"
                ? "bg-[#FFFFFF] shadow-[0_0_0_3px_rgba(255,255,255,0.2)]"
                : "bg-[#1E2024] shadow-[0_0_0_3px_rgba(30,32,36,0.09)]"
            }`}
          />
          <span className="truncate">
            {readyCount} 本地引擎已就绪 · <span className="font-mono">127.0.0.1</span>
          </span>
        </span>
      </button>
    </aside>
  );
}
