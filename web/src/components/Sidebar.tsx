import type { AgentRecord, ChannelRecord } from "../../../src/shared/types.ts";
import { AgentStatusDot } from "./Icons.tsx";

export type SettingsTab = "agents" | "engines" | "assistant" | "system";

export type ActiveNav =
  | { kind: "onboarding" }
  | { kind: "channel"; channelId: string }
  | { kind: "new-channel" }
  | { kind: "edit-channel"; channelId: string }
  | { kind: "settings"; tab: SettingsTab; agentId?: string | null };

interface SidebarProps {
  channels: ChannelRecord[];
  agents: AgentRecord[];
  assistantChannelId: string | null;
  openTaskCounts: Record<string, number>;
  activeNav: ActiveNav;
  onSelectChannel: (channelId: string) => void;
  onNewChannel: () => void;
  onOpenSettings: () => void;
  onOpenSearch: () => void;
}

export function Sidebar({
  channels,
  agents,
  assistantChannelId,
  openTaskCounts,
  activeNav,
  onSelectChannel,
  onNewChannel,
  onOpenSettings,
  onOpenSearch,
}: SidebarProps) {
  const assistant = agents.find((a) => a.isAssistant) ?? null;
  const projectChannels = channels.filter((c) => !c.isDirect && c.name !== "assistant");

  const isAssistantActive =
    Boolean(assistantChannelId) &&
    activeNav.kind === "channel" &&
    activeNav.channelId === assistantChannelId;

  return (
    <aside className="w-[176px] shrink-0 bg-[#FAFAFC] border-r border-[#EAEAEF] flex flex-col justify-between px-[18px] pt-[14px] pb-[16px] text-[13.5px] select-none">
      <div className="flex flex-col flex-1 min-h-0 overflow-y-auto no-scrollbar">
        <div className="flex items-baseline justify-between pb-5">
          <span className="font-medium text-[13.5px] tracking-[0.02em] text-[#18181A]">
            raft-lite
          </span>
          <button
            type="button"
            onClick={onNewChannel}
            title="新建频道"
            className="text-[14px] leading-none text-[#8E8E96] hover:text-[#18181A] transition cursor-pointer"
          >
            +
          </button>
        </div>

        <nav className="flex flex-col gap-1">
          {assistant && assistantChannelId && (
            <button
              type="button"
              onClick={() => onSelectChannel(assistantChannelId)}
              className={`w-full flex items-center justify-between py-[5px] text-left leading-[1.6] transition cursor-pointer ${
                isAssistantActive
                  ? "text-[#18181A] font-medium"
                  : "text-[#8E8E96] hover:text-[#52525B]"
              }`}
            >
              <span className="truncate">{assistant.name || "助手"}</span>
              <AgentStatusDot status={assistant.status} onlyActive />
            </button>
          )}

          {projectChannels.map((ch) => {
            const isActive =
              (activeNav.kind === "channel" || activeNav.kind === "edit-channel") &&
              activeNav.channelId === ch.id;
            const openCount = openTaskCounts[ch.id] ?? 0;

            return (
              <button
                key={ch.id}
                type="button"
                onClick={() => onSelectChannel(ch.id)}
                className={`w-full flex items-center justify-between gap-2 py-[5px] text-left leading-[1.6] transition cursor-pointer ${
                  isActive
                    ? "text-[#18181A] font-medium"
                    : "text-[#8E8E96] hover:text-[#52525B]"
                }`}
              >
                <span className="truncate min-w-0"># {ch.name}</span>
                {openCount > 0 && (
                  <span className="font-mono text-[11px] text-[#8E8E96] shrink-0 tabular-nums">
                    {openCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="pt-3 border-t border-[#EAEAEF] text-[12px] leading-[1.5] text-[#8E8E96] flex items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenSettings}
          className={`transition cursor-pointer ${
            activeNav.kind === "settings"
              ? "text-[#18181A] font-medium"
              : "text-[#8E8E96] hover:text-[#18181A]"
          }`}
        >
          设置
        </button>
        <span>·</span>
        <button
          type="button"
          onClick={onOpenSearch}
          title="搜索 (⌘K)"
          className="text-[#8E8E96] hover:text-[#18181A] transition cursor-pointer"
        >
          搜索
        </button>
      </div>
    </aside>
  );
}
