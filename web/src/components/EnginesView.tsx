import { useState } from "react";
import { api } from "../api.ts";
import type { EngineInfo } from "../../../src/shared/types.ts";

interface EnginesViewProps {
  engines: EngineInfo[];
  activeChannelName?: string | null;
  onBackToChannel?: (tab: "chat" | "tasks") => void;
  onOpenAgents?: () => void;
  onRefresh: () => Promise<void>;
  onCreateAgentWithEngine: (engineId: string) => void;
}

export function EnginesView({
  engines,
  activeChannelName,
  onBackToChannel,
  onOpenAgents,
  onRefresh,
  onCreateAgentWithEngine,
}: EnginesViewProps) {
  const [scanning, setScanning] = useState(false);
  const [editingKeyId, setEditingKeyId] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const readyEngines = engines.filter((e) => e.available && e.authenticated);
  const unavailableEngines = engines.filter((e) => !e.available || !e.authenticated);

  const handleScan = async () => {
    if (scanning) return;
    setScanning(true);
    setFeedback(null);
    try {
      await onRefresh();
    } finally {
      setScanning(false);
    }
  };

  const handleSaveKey = async (engineId: string, keyValue: string | null) => {
    setSavingKey(true);
    setFeedback(null);
    try {
      await api.setEngineCredentials(engineId, keyValue);
      await onRefresh();
      setEditingKeyId(null);
      setKeyDraft("");
      setFeedback(
        keyValue
          ? `已将 ${engineId} 密钥安全写入 ~/.raftlite/secrets.json (0600)`
          : `已清除 ${engineId} 本机密钥`,
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "保存密钥失败");
    } finally {
      setSavingKey(false);
    }
  };

  const renderEngineCard = (eng: EngineInfo, isReady: boolean) => {
    const metaParts = [eng.version, eng.binaryPath].filter(Boolean);
    const modelIds = (eng.models ?? []).map((m) => m.id);
    const isEditing = editingKeyId === eng.id;
    const statusLabel = isReady ? "已就绪" : eng.available ? "待配密钥/登录" : "未安装";

    return (
      <div
        key={eng.id}
        className="rounded-[16px] bg-[#F7F8FA] border border-[#ECEEF2] hover:border-[#DDE1E8] p-4 flex flex-col justify-between gap-3 transition"
      >
        <div className="space-y-2">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="font-semibold text-[13.5px] text-[#1E2024] flex items-center gap-2 flex-wrap">
                <span>{eng.name || eng.id}</span>
                <span className="font-mono font-normal text-[11px] text-[#7C828D]">{eng.id}</span>
              </div>
              {metaParts.length > 0 && (
                <div className="font-mono text-[10.5px] text-[#A2A8B4] truncate mt-0.5">
                  {metaParts.join(" · ")}
                </div>
              )}
            </div>

            <span
              className={`px-2.5 py-0.5 rounded-full font-mono text-[10.5px] shrink-0 border ${
                isReady
                  ? "bg-[#1E2024] text-[#FFFFFF] border-[#1E2024]"
                  : "bg-[#FFFFFF] text-[#7C828D] border-[#ECEEF2]"
              }`}
            >
              {statusLabel}
            </span>
          </div>

          <div className="text-xs text-[#4A4F59] leading-relaxed">
            <span>
              {eng.statusNote ||
                (isReady
                  ? "已安装且本机认证就绪"
                  : eng.available
                    ? "已检测到可执行文件，可配置 API Key 或在终端完成登录"
                    : "本机未检测到对应 CLI，安装后点击「重新扫描」即可自动识别")}
            </span>
          </div>

          {modelIds.length > 0 && (
            <div className="flex items-center gap-1 flex-wrap pt-0.5">
              {modelIds.slice(0, 4).map((mId) => (
                <span
                  key={mId}
                  className="px-2 py-0.5 rounded-full bg-[#FFFFFF] border border-[#ECEEF2] font-mono text-[10px] text-[#7C828D]"
                >
                  {mId}
                </span>
              ))}
              {modelIds.length > 4 && (
                <span className="font-mono text-[10px] text-[#A2A8B4] pl-1">
                  +{modelIds.length - 4}
                </span>
              )}
            </div>
          )}
        </div>

        {(eng.available || isReady) && (
          <div className="flex items-center gap-2 pt-1">
            {eng.available && (
              <button
                type="button"
                onClick={() => {
                  if (isEditing) {
                    setEditingKeyId(null);
                    setKeyDraft("");
                  } else {
                    setEditingKeyId(eng.id);
                    setKeyDraft("");
                  }
                }}
                className="px-2.5 py-1 rounded-full bg-[#FFFFFF] hover:bg-[#F1F3F6] border border-[#DDE1E8] text-[11px] font-medium text-[#4A4F59] hover:text-[#1E2024] transition cursor-pointer"
              >
                {eng.hasApiKey ? "更新密钥" : "配置密钥"}
              </button>
            )}
            {isReady && (
              <button
                type="button"
                onClick={() => onCreateAgentWithEngine(eng.id)}
                className="px-2.5 py-1 rounded-full bg-[#FFFFFF] hover:bg-[#1E2024] hover:text-[#FFFFFF] border border-[#DDE1E8] hover:border-[#1E2024] text-[11px] font-medium text-[#1E2024] transition cursor-pointer"
              >
                + 招募 Agent
              </button>
            )}
          </div>
        )}

        {isEditing && (
          <div className="pt-2.5 border-t border-[#ECEEF2] flex flex-wrap items-center gap-2">
            <input
              type="password"
              autoFocus
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              placeholder={`输入 ${eng.apiKeyEnv ?? `${eng.id.toUpperCase()}_API_KEY`}（0600 权限存于 ~/.raftlite）`}
              className="flex-1 min-w-[180px] px-3 py-1.5 rounded-[10px] bg-[#FFFFFF] border border-[#DDE1E8] focus:border-[#4A4F59] font-mono text-xs text-[#1E2024] outline-none"
            />
            <button
              type="button"
              disabled={!keyDraft.trim() || savingKey}
              onClick={() => void handleSaveKey(eng.id, keyDraft.trim())}
              className="px-3 py-1.5 rounded-full bg-[#1E2024] text-[#FFFFFF] hover:opacity-90 disabled:opacity-40 text-xs font-medium cursor-pointer"
            >
              {savingKey ? "保存中…" : "保存验证"}
            </button>
            {eng.hasApiKey && (
              <button
                type="button"
                disabled={savingKey}
                onClick={() => void handleSaveKey(eng.id, null)}
                className="px-2.5 py-1.5 rounded-full bg-[#FFFFFF] border border-[#DDE1E8] text-[#7C828D] hover:text-[#1E2024] text-xs cursor-pointer"
              >
                清除密钥
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <main className="flex-1 nordic-island flex flex-col min-w-0 min-h-0 overflow-hidden">
      <header className="px-5 py-3 border-b border-[#ECEEF2] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <h1 className="font-semibold text-[15.5px] tracking-tight text-[#1E2024] shrink-0">
            本地引擎连接
          </h1>
          <span className="px-2.5 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[11px] text-[#7C828D] truncate hidden sm:inline-block">
            @botiverse/oar · 127.0.0.1 零云端托管
          </span>
          <button
            type="button"
            onClick={handleScan}
            disabled={scanning}
            className="px-3 py-1 rounded-full bg-[#F7F8FA] hover:bg-[#F1F3F6] border border-[#DDE1E8] text-[11.5px] font-medium text-[#1E2024] disabled:opacity-50 transition shrink-0 cursor-pointer"
          >
            {scanning ? "正在扫描…" : "↻ 重新扫描"}
          </button>
        </div>

        <div className="inline-flex items-center p-[3px] rounded-full bg-[#F1F3F6] gap-0.5 overflow-x-auto max-w-full">
          {onBackToChannel && (
            <>
              <button
                type="button"
                onClick={() => onBackToChannel("chat")}
                className="px-3 py-1 rounded-full text-xs text-[#7C828D] hover:text-[#1E2024] whitespace-nowrap transition cursor-pointer"
              >
                {activeChannelName ? `#${activeChannelName} 对话` : "对话流"}
              </button>
              <button
                type="button"
                onClick={() => onBackToChannel("tasks")}
                className="px-3 py-1 rounded-full text-xs text-[#7C828D] hover:text-[#1E2024] whitespace-nowrap transition cursor-pointer"
              >
                任务看板
              </button>
            </>
          )}
          {onOpenAgents && (
            <button
              type="button"
              onClick={onOpenAgents}
              className="px-3 py-1 rounded-full text-xs text-[#7C828D] hover:text-[#1E2024] whitespace-nowrap transition cursor-pointer"
            >
              团队成员 & ROLE.md
            </button>
          )}
          <button
            type="button"
            className="px-3 py-1 rounded-full text-xs bg-[#FFFFFF] text-[#1E2024] font-medium shadow-[0_1px_4px_rgba(15,23,42,0.06)] whitespace-nowrap cursor-default"
          >
            本地引擎
          </button>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 max-w-5xl space-y-6 text-xs">
        {feedback && (
          <div className="px-3.5 py-2.5 rounded-[12px] border border-[#DDE1E8] bg-[#F7F8FA] font-mono text-[11.5px] text-[#1E2024]">
            {feedback}
          </div>
        )}

        {/* Group 1: Ready Engines */}
        <section className="space-y-2.5">
          <div className="text-[11.5px] font-semibold text-[#7C828D] px-0.5">
            已在本机识别就绪 ({readyEngines.length})
          </div>

          {readyEngines.length === 0 ? (
            <div className="px-5 py-6 rounded-[16px] border border-[#ECEEF2] bg-[#F7F8FA] text-[#7C828D] leading-relaxed">
              暂未探测到已登录就绪的本地引擎。可在下方已安装的引擎卡片点击「配置密钥」，或在终端安装登录任意受支持的 CLI（如{" "}
              <code className="font-mono text-[#1E2024]">claude</code>、
              <code className="font-mono text-[#1E2024]">codex</code>、
              <code className="font-mono text-[#1E2024]">kimi</code>、
              <code className="font-mono text-[#1E2024]">opencode</code>
              ），随后点击顶部「重新扫描」。
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {readyEngines.map((eng) => renderEngineCard(eng, true))}
            </div>
          )}
        </section>

        {/* Group 2: Unauthenticated or Uninstalled */}
        {unavailableEngines.length > 0 && (
          <section className="space-y-2.5">
            <div className="text-[11.5px] font-semibold text-[#7C828D] px-0.5">
              待配密钥或未安装 ({unavailableEngines.length})
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {unavailableEngines.map((eng) => renderEngineCard(eng, false))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
