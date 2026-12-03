import { useState } from "react";
import type { EngineInfo } from "../../../src/shared/types.ts";

interface EnginesViewProps {
  engines: EngineInfo[];
  onRefresh: () => Promise<void>;
  onCreateAgentWithEngine: (engineId: string) => void;
}

export function EnginesView({
  engines,
  onRefresh,
  onCreateAgentWithEngine,
}: EnginesViewProps) {
  const [scanning, setScanning] = useState(false);

  const readyEngines = engines.filter((e) => e.available && e.authenticated);
  const unavailableEngines = engines.filter((e) => !e.available || !e.authenticated);

  const handleScan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      await onRefresh();
    } finally {
      setScanning(false);
    }
  };

  return (
    <main className="flex-1 flex flex-col min-w-0 bg-[#FFFFFF]">
      <header className="h-[48px] shrink-0 px-6 border-b border-[#E5E5E7] flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-medium text-sm text-[#141416] shrink-0">本地引擎连接</span>
          <span className="text-xs text-[#787880] truncate">
            基于 OAR 自动探测本机已安装的 CLI 与登录状态，无需重复填写密钥
          </span>
        </div>
        <button
          type="button"
          onClick={handleScan}
          disabled={scanning}
          className="px-2.5 py-1 rounded-md border border-[#E5E5E7] text-xs text-[#141416] hover:bg-[#F4F4F5] disabled:opacity-50 transition shrink-0 cursor-pointer"
        >
          {scanning ? "正在扫描…" : "重新扫描"}
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-8 py-6 max-w-3xl space-y-6 text-xs">
        {/* Group 1: Ready Engines */}
        <div className="space-y-2">
          <div className="text-[#787880] font-medium">
            已在本机识别就绪 ({readyEngines.length})
          </div>

          {readyEngines.length === 0 ? (
            <div className="px-4 py-6 rounded-lg border border-[#E5E5E7] bg-[#FAFAFA] text-[#787880] leading-relaxed">
              暂未探测到已登录就绪的本地引擎。请先在终端安装并登录任意受支持的 CLI（如{" "}
              <code className="font-mono text-[#141416]">claude</code>、
              <code className="font-mono text-[#141416]">codex</code>、
              <code className="font-mono text-[#141416]">kimi</code> 或{" "}
              <code className="font-mono text-[#141416]">opencode</code>
              ），随后点击右上角「重新扫描」。
            </div>
          ) : (
            <div className="divide-y divide-[#E5E5E7] border border-[#E5E5E7] rounded-lg bg-[#FFFFFF]">
              {readyEngines.map((eng) => {
                const metaParts = [eng.version, eng.binaryPath].filter(Boolean);
                const modelIds = (eng.models ?? []).map((m) => m.id);
                return (
                  <div
                    key={eng.id}
                    className="px-4 py-3.5 flex items-center justify-between gap-4"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="font-medium text-[13px] text-[#141416] flex flex-wrap items-baseline gap-2">
                        <span>{eng.name || eng.id}</span>
                        <span className="font-mono text-[11px] text-[#787880]">
                          {eng.id}
                          {metaParts.length > 0 ? ` · ${metaParts.join(" · ")}` : ""}
                        </span>
                      </div>
                      <div className="text-[#52525B] leading-relaxed">
                        <span>{eng.statusNote || "已安装且登录就绪"}</span>
                        {modelIds.length > 0 && (
                          <span>
                            {" "}
                            · 可选模型:{" "}
                            <span className="font-mono text-[11px] text-[#787880]">
                              {modelIds.slice(0, 5).join(", ")}
                              {modelIds.length > 5 ? ` 等 ${modelIds.length} 个模型` : ""}
                            </span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onCreateAgentWithEngine(eng.id)}
                        className="px-2 py-0.5 rounded border border-[#E5E5E7] text-[11px] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
                      >
                        创建 Agent
                      </button>
                      <span className="px-2 py-0.5 rounded border border-[#E5E5E7] bg-[#FAFAFA] font-mono text-[11px] text-[#141416]">
                        已启用
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Group 2: Unauthenticated or Uninstalled */}
        {unavailableEngines.length > 0 && (
          <div className="space-y-2">
            <div className="text-[#787880] font-medium">
              未登录或未安装 ({unavailableEngines.length})
            </div>

            <div className="divide-y divide-[#E5E5E7] border border-[#E5E5E7] rounded-lg bg-[#FFFFFF]">
              {unavailableEngines.map((eng) => {
                const metaParts = [eng.version, eng.binaryPath].filter(Boolean);
                const statusLabel = eng.available ? "未登录" : "未安装";
                const fallbackNote = eng.available
                  ? "已检测到可执行文件，请在终端完成 CLI 登录或配置凭证后重新扫描"
                  : "本机未检测到对应 CLI，安装后点击「重新扫描」即可自动识别";

                return (
                  <div
                    key={eng.id}
                    className="px-4 py-3 flex items-center justify-between gap-4 text-[#787880]"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="text-[13px] text-[#141416] flex flex-wrap items-baseline gap-2">
                        <span>{eng.name || eng.id}</span>
                        <span className="font-mono text-[11px] text-[#787880]">
                          {eng.id}
                          {metaParts.length > 0 ? ` · ${metaParts.join(" · ")}` : ""}
                        </span>
                      </div>
                      <div className="text-xs text-[#787880]">
                        {eng.statusNote || fallbackNote}
                      </div>
                    </div>

                    <span className="px-2 py-0.5 rounded border border-[#E5E5E7] bg-[#FAFAFA] font-mono text-[11px] text-[#787880] shrink-0">
                      {statusLabel}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
