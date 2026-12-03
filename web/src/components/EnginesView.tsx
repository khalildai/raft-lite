import { useState } from "react";
import { api } from "../api.ts";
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

  const renderEngineRow = (eng: EngineInfo, isReady: boolean) => {
    const metaParts = [eng.version, eng.binaryPath].filter(Boolean);
    const modelIds = (eng.models ?? []).map((m) => m.id);
    const isEditing = editingKeyId === eng.id;
    const statusLabel = isReady ? "已就绪" : eng.available ? "待配密钥/登录" : "未安装";

    return (
      <div key={eng.id} className="px-4 py-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="font-medium text-[13px] text-[#141416] flex flex-wrap items-baseline gap-2">
              <span>{eng.name || eng.id}</span>
              <span className="font-mono text-[11px] text-[#787880]">
                {eng.id}
                {metaParts.length > 0 ? ` · ${metaParts.join(" · ")}` : ""}
              </span>
            </div>
            <div className="text-[#52525B] leading-relaxed">
              <span>
                {eng.statusNote ||
                  (isReady
                    ? "已安装且认证就绪"
                    : eng.available
                      ? "已检测到可执行文件，可配置 API Key 或在终端完成登录"
                      : "本机未检测到对应 CLI，安装后点击「重新扫描」即可自动识别")}
              </span>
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
                className="px-2 py-0.5 rounded border border-[#E5E5E7] text-[11px] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
              >
                {eng.hasApiKey ? "更新密钥" : "配置密钥"}
              </button>
            )}
            {isReady && (
              <button
                type="button"
                onClick={() => onCreateAgentWithEngine(eng.id)}
                className="px-2 py-0.5 rounded border border-[#E5E5E7] text-[11px] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
              >
                创建 Agent
              </button>
            )}
            <span
              className={`px-2 py-0.5 rounded border border-[#E5E5E7] bg-[#FAFAFA] font-mono text-[11px] ${
                isReady ? "text-[#141416]" : "text-[#787880]"
              }`}
            >
              {statusLabel}
            </span>
          </div>
        </div>

        {isEditing && (
          <div className="pt-2 border-t border-[#E5E5E7]/70 flex items-center gap-2">
            <input
              type="password"
              autoFocus
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              placeholder={`输入 ${eng.apiKeyEnv ?? `${eng.id.toUpperCase()}_API_KEY`}（仅以 0600 权限保存在本机 ~/.raftlite/secrets.json）`}
              className="flex-1 px-2.5 py-1.5 rounded bg-[#FAFAFA] border border-[#E5E5E7] focus:border-[#141416] font-mono text-xs text-[#141416] outline-none"
            />
            <button
              type="button"
              disabled={!keyDraft.trim() || savingKey}
              onClick={() => void handleSaveKey(eng.id, keyDraft.trim())}
              className="px-2.5 py-1.5 rounded bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] disabled:opacity-40 text-xs font-medium cursor-pointer"
            >
              {savingKey ? "保存中…" : "保存并验证"}
            </button>
            {eng.hasApiKey && (
              <button
                type="button"
                disabled={savingKey}
                onClick={() => void handleSaveKey(eng.id, null)}
                className="px-2.5 py-1.5 rounded border border-[#E5E5E7] text-[#787880] hover:text-[#141416] text-xs cursor-pointer"
              >
                清除已存密钥
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <main className="flex-1 flex flex-col min-w-0 bg-[#FFFFFF]">
      <header className="h-[48px] shrink-0 px-6 border-b border-[#E5E5E7] flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-medium text-sm text-[#141416] shrink-0">本地引擎连接</span>
          <span className="text-xs text-[#787880] truncate">
            基于 OAR 统一探测本机 CLI；API Key 仅以 0600 权限保存在 ~/.raftlite/secrets.json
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
        {feedback && (
          <div className="px-3 py-2 rounded-md border border-[#E5E5E7] bg-[#FAFAFA] font-mono text-[11.5px] text-[#141416]">
            {feedback}
          </div>
        )}

        {/* Group 1: Ready Engines */}
        <div className="space-y-2">
          <div className="text-[#787880] font-medium">
            已在本机识别就绪 ({readyEngines.length})
          </div>

          {readyEngines.length === 0 ? (
            <div className="px-4 py-6 rounded-lg border border-[#E5E5E7] bg-[#FAFAFA] text-[#787880] leading-relaxed">
              暂未探测到已登录就绪的本地引擎。可在下方已安装的引擎行点击「配置密钥」，或在终端安装登录任意受支持的 CLI（如{" "}
              <code className="font-mono text-[#141416]">dsh</code>、
              <code className="font-mono text-[#141416]">claude</code>、
              <code className="font-mono text-[#141416]">codex</code>、
              <code className="font-mono text-[#141416]">kimi</code>
              ），随后点击右上角「重新扫描」。
            </div>
          ) : (
            <div className="divide-y divide-[#E5E5E7] border border-[#E5E5E7] rounded-lg bg-[#FFFFFF]">
              {readyEngines.map((eng) => renderEngineRow(eng, true))}
            </div>
          )}
        </div>

        {/* Group 2: Unauthenticated or Uninstalled */}
        {unavailableEngines.length > 0 && (
          <div className="space-y-2">
            <div className="text-[#787880] font-medium">
              待配密钥或未安装 ({unavailableEngines.length})
            </div>

            <div className="divide-y divide-[#E5E5E7] border border-[#E5E5E7] rounded-lg bg-[#FFFFFF]">
              {unavailableEngines.map((eng) => renderEngineRow(eng, false))}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
