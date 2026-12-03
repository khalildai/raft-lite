import type { AgentRecord, ChannelRecord, EngineInfo } from "../../../src/shared/types.ts";
import { AgentStatusDot, PlusIcon } from "./Icons.tsx";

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
  openTaskCounts: Record<string, number>;
  activeNav: ActiveNav;
  sseConnected: boolean;
  onSelectChannel: (channelId: string) => void;
  onNewChannel: () => void;
  onSelectAgent: (agentId: string) => void;
  onNewAgent: () => void;
  onOpenEngines: () => void;
  onOpenSearch: () => void;
}

export function Sidebar({
  channels,
  agents,
  engines,
  assistantChannelId,
  openTaskCounts,
  activeNav,
  sseConnected,
  onSelectChannel,
  onNewChannel,
  onSelectAgent,
  onNewAgent,
  onOpenEngines,
  onOpenSearch,
}: SidebarProps) {
  const readyCount = engines.filter((e) => e.available && e.authenticated).length;
  const assistant = agents.find((a) => a.isAssistant) ?? null;
  const projectChannels = channels.filter((c) => !c.isDirect && c.name !== "assistant");
  const workerAgents = agents.filter((a) => !a.isAssistant);

  const isAssistantActive =
    Boolean(assistantChannelId) &&
    activeNav.kind === "channel" &&
    activeNav.channelId === assistantChannelId;

  return (
    <aside className="w-[208px] shrink-0 bg-[#FAFAFA] border-r border-[#E5E5E7] flex flex-col justify-between text-[13px] select-none">
      <div className="p-3 space-y-4 overflow-y-auto flex-1 min-h-0">
        {/* Brand Header */}
        <div className="flex items-center justify-between px-1.5 pt-0.5">
          <div className="flex items-center gap-2">
            <span className="w-4 h-4 rounded border border-[#141416] bg-[#141416] text-[#FFFFFF] font-mono text-[10px] font-semibold flex items-center justify-center leading-none">
              r
            </span>
            <span className="font-mono text-[12px] font-medium tracking-tight text-[#141416]">
              raft-lite
            </span>
          </div>
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              sseConnected ? "bg-[#141416]/60" : "bg-[#787880]/30"
            }`}
            title={sseConnected ? "实时事件流已连接（支持断线自动回放）" : "实时事件流重连中"}
          />
        </div>

        {/* Quiet Quick Search Trigger (⌘K) */}
        <button
          type="button"
          onClick={onOpenSearch}
          className="w-full px-2.5 py-1.5 rounded-md border border-[#E5E5E7] bg-[#FFFFFF] hover:bg-[#F4F4F5] flex items-center justify-between text-xs text-[#787880] hover:text-[#141416] transition cursor-pointer"
        >
          <span>搜索消息与任务…</span>
          <span className="font-mono text-[10.5px]">⌘K</span>
        </button>

        {/* Pinned Top: Chief Assistant */}
        {assistant && assistantChannelId && (
          <div>
            <button
              type="button"
              onClick={() => onSelectChannel(assistantChannelId)}
              className={`w-full flex items-center justify-between px-2.5 py-2 rounded-md text-left transition cursor-pointer ${
                isAssistantActive
                  ? "bg-[#FFFFFF] border border-[#E5E5E7] font-medium text-[#141416] shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
                  : "border border-transparent text-[#141416] hover:bg-[#F4F4F5]"
              }`}
            >
              <span className="flex items-center gap-2 truncate min-w-0">
                <AgentStatusDot status={assistant.status} />
                <span className="truncate">{assistant.name}</span>
              </span>
              <span className="text-[11px] font-mono text-[#787880] ml-2 shrink-0">
                {assistant.engine}
              </span>
            </button>
          </div>
        )}

        {/* Project Channels Section */}
        <div>
          <div className="px-2 mb-1 flex items-center justify-between text-[11px] text-[#787880]">
            <span>频道</span>
            <button
              type="button"
              onClick={onNewChannel}
              title="新建频道"
              className="p-0.5 rounded hover:bg-[#F4F4F5] hover:text-[#141416] transition cursor-pointer"
            >
              <PlusIcon className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-0.5">
            {projectChannels.length === 0 ? (
              <div className="px-2 py-1 text-[11.5px] text-[#787880]">
                跟助手对话即可自动创建
              </div>
            ) : (
              projectChannels.map((ch) => {
                const isActive =
                  (activeNav.kind === "channel" || activeNav.kind === "edit-channel") &&
                  activeNav.channelId === ch.id;
                const openCount = openTaskCounts[ch.id] ?? 0;

                return (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => onSelectChannel(ch.id)}
                    className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-left transition cursor-pointer ${
                      isActive
                        ? "bg-[#FFFFFF] border border-[#E5E5E7] font-medium text-[#141416]"
                        : "border border-transparent text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5]"
                    }`}
                  >
                    <span className="truncate min-w-0">
                      <span className="text-[#787880] font-mono mr-1">#</span>
                      {ch.name}
                    </span>
                    {openCount > 0 && (
                      <span
                        title={`未完成任务: ${openCount}`}
                        className="text-[11px] font-mono text-[#787880] ml-2 shrink-0"
                      >
                        {openCount}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Specialist Teammates Section */}
        <div>
          <div className="px-2 mb-1 flex items-center justify-between text-[11px] text-[#787880]">
            <span>团队成员</span>
            <button
              type="button"
              onClick={onNewAgent}
              title="新建 Agent"
              className="p-0.5 rounded hover:bg-[#F4F4F5] hover:text-[#141416] transition cursor-pointer"
            >
              <PlusIcon className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-0.5">
            {workerAgents.length === 0 ? (
              <div className="px-2 py-1 text-[11.5px] text-[#787880]">
                暂无成员
              </div>
            ) : (
              workerAgents.map((ag) => {
                const isActive = activeNav.kind === "agents" && activeNav.agentId === ag.id;
                return (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => onSelectAgent(ag.id)}
                    className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-left transition cursor-pointer ${
                      isActive
                        ? "bg-[#FFFFFF] border border-[#E5E5E7] font-medium text-[#141416]"
                        : "border border-transparent text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5]"
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate min-w-0">
                      <AgentStatusDot status={ag.status} />
                      <span className="truncate">{ag.name}</span>
                    </span>
                    <span className="text-[11px] font-mono text-[#787880] ml-2 shrink-0">
                      {ag.engine}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Footer: Local Engines & Local-Only Security Indicator */}
      <div className="p-2.5 border-t border-[#E5E5E7] space-y-1">
        <button
          type="button"
          onClick={onOpenEngines}
          className={`w-full flex items-center justify-between px-2 py-1.5 rounded-md text-xs transition cursor-pointer ${
            activeNav.kind === "engines"
              ? "bg-[#FFFFFF] border border-[#E5E5E7] font-medium text-[#141416]"
              : "border border-transparent text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5]"
          }`}
        >
          <span>本地引擎</span>
          <span className="font-mono text-[11px] text-[#787880]">{readyCount} 就绪</span>
        </button>
        <div
          className="px-2 py-0.5 flex items-center justify-between font-mono text-[10.5px] text-[#787880]"
          title="零云端、零账号、同源防重绑定保护，全部数据 0600 权限保存在 ~/.raftlite"
        >
          <span>127.0.0.1</span>
          <span>数据仅存本机</span>
        </div>
      </div>
    </aside>
  );
}
