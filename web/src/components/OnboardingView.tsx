import type { AgentRecord, EngineInfo } from "../../../src/shared/types.ts";
import { ArrowRightIcon, TaskStatusIcon } from "./Icons.tsx";

interface OnboardingViewProps {
  agents: AgentRecord[];
  engines: EngineInfo[];
  onCreateAgent: () => void;
  onCreateChannel: () => void;
  onOpenEngines: () => void;
}

export function OnboardingView({
  agents,
  engines,
  onCreateAgent,
  onCreateChannel,
  onOpenEngines,
}: OnboardingViewProps) {
  const readyEngines = engines.filter((e) => e.available && e.authenticated);
  const hasAgents = agents.length > 0;

  return (
    <main className="flex-1 flex flex-col items-center justify-center px-8 py-12 bg-[#FFFFFF] min-w-0">
      <div className="w-full max-w-lg space-y-6">
        <div className="space-y-1.5">
          <div className="font-mono text-[11px] text-[#787880] tracking-wider">
            raft-lite · 127.0.0.1 ONLY · ZERO CLOUD
          </div>
          <h1 className="text-lg font-semibold text-[#141416] tracking-tight">
            {hasAgents ? "创建第一个频道开始协作" : "极致轻量、数据不出本机的 Agent 团队工作台"}
          </h1>
          <p className="text-xs text-[#52525B] leading-relaxed">
            无云端中转、无账号注册、无遥测上报。直接调用你电脑上已安装的本地引擎组建多 Agent 频道团队，所有对话、任务与长期记忆 100% 留存在本机 <code className="font-mono text-[#141416]">~/.raftlite</code>。
          </p>
        </div>

        {/* 2-Step Minimalist Guide */}
        <div className="divide-y divide-[#E5E5E7] border border-[#E5E5E7] rounded-lg bg-[#FAFAFA]">
          <div className="p-4 flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="mt-0.5">
                <TaskStatusIcon status={hasAgents ? "done" : "doing"} />
              </div>
              <div className="space-y-1">
                <div className="text-[13px] font-medium text-[#141416]">
                  1. 选择本机可用引擎创建第一个 Agent
                </div>
                <div className="text-xs text-[#787880] leading-relaxed">
                  {hasAgents
                    ? `已创建 ${agents.length} 个 Agent（${agents.map((a) => `@${a.handle}`).join(", ")}）`
                    : "绑定 claude / codex / kimi / opencode 等本地引擎，定义职责边界与默认工作目录。"}
                </div>
              </div>
            </div>
          </div>

          <div className="p-4 flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="mt-0.5">
                <TaskStatusIcon status={hasAgents ? "doing" : "todo"} />
              </div>
              <div className="space-y-1">
                <div className="text-[13px] font-medium text-[#141416]">
                  2. 创建频道开始协作
                </div>
                <div className="text-xs text-[#787880] leading-relaxed">
                  关联本地代码目录，勾选参与协作的 Agents，即可直接群聊点名或将讨论转为任务。
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Engine Detection Status Strip */}
        <div className="px-3.5 py-2.5 rounded-md border border-[#E5E5E7] bg-[#FFFFFF] flex items-center justify-between text-xs">
          <span className="text-[#52525B]">
            本机引擎状态：
            <span className="font-mono text-[#141416] ml-1">
              {readyEngines.length > 0
                ? `${readyEngines.length} 个引擎就绪 (${readyEngines.map((e) => e.id).join(", ")})`
                : "点击右侧检查或扫描本地 CLI"}
            </span>
          </span>
          <button
            type="button"
            onClick={onOpenEngines}
            className="text-[#787880] hover:text-[#141416] font-mono text-[11px] cursor-pointer"
          >
            查看引擎 →
          </button>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2.5 pt-1">
          {!hasAgents ? (
            <button
              type="button"
              onClick={onCreateAgent}
              className="px-4 py-2 rounded-md bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] text-xs font-medium inline-flex items-center gap-2 transition cursor-pointer"
            >
              <span>创建第一个 Agent</span>
              <ArrowRightIcon />
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onCreateChannel}
                className="px-4 py-2 rounded-md bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] text-xs font-medium inline-flex items-center gap-2 transition cursor-pointer"
              >
                <span>创建频道开始协作</span>
                <ArrowRightIcon />
              </button>
              <button
                type="button"
                onClick={onCreateAgent}
                className="px-3 py-2 rounded-md border border-[#E5E5E7] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] text-xs transition cursor-pointer"
              >
                继续添加 Agent
              </button>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
