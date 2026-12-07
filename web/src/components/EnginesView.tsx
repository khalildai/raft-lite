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
  const otherEngines = engines.filter((e) => !e.available || !e.authenticated);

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
      setFeedback(keyValue ? `已保存 ${engineId} 密钥` : `已清除 ${engineId} 密钥`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSavingKey(false);
    }
  };

  const renderRow = (eng: EngineInfo, isReady: boolean) => {
    const isEditing = editingKeyId === eng.id;
    const statusLabel = isReady ? "已就绪" : eng.available ? "未配置" : "未安装";

    return (
      <div key={eng.id} className="py-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="font-medium text-[13px] text-[#18191B] flex items-baseline gap-2">
              <span>{eng.name || eng.id}</span>
              <span className="font-mono text-[11px] text-[#8A8F98]">{eng.id}</span>
            </div>
            {eng.statusNote && (
              <div className="text-xs text-[#8A8F98] truncate mt-0.5">{eng.statusNote}</div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0 text-xs">
            {eng.available && (
              <button
                type="button"
                onClick={() => {
                  setEditingKeyId(isEditing ? null : eng.id);
                  setKeyDraft("");
                }}
                className="px-2.5 py-1 rounded-lg text-[#52565E] hover:text-[#18191B] hover:bg-[#EFF1F5] transition cursor-pointer"
              >
                {eng.hasApiKey ? "修改密钥" : "配置密钥"}
              </button>
            )}
            {isReady && (
              <button
                type="button"
                onClick={() => onCreateAgentWithEngine(eng.id)}
                className="px-2.5 py-1 rounded-lg text-[#52565E] hover:text-[#18191B] hover:bg-[#EFF1F5] transition cursor-pointer"
              >
                新建成员
              </button>
            )}
            <span className={`text-[11.5px] ${isReady ? "text-[#18191B]" : "text-[#8A8F98]"}`}>
              {statusLabel}
            </span>
          </div>
        </div>

        {isEditing && (
          <div className="flex items-center gap-2 pt-1">
            <input
              type="password"
              autoFocus
              value={keyDraft}
              onChange={(e) => setKeyDraft(e.target.value)}
              placeholder={`输入 ${eng.apiKeyEnv ?? "API Key"}`}
              className="flex-1 px-3 py-1.5 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] focus:bg-[#FFFFFF] focus:border-[#18191B] font-mono text-xs text-[#18191B] outline-none"
            />
            <button
              type="button"
              disabled={!keyDraft.trim() || savingKey}
              onClick={() => void handleSaveKey(eng.id, keyDraft.trim())}
              className="px-3 py-1.5 rounded-lg bg-[#18191B] text-[#FFFFFF] disabled:opacity-40 text-xs font-medium cursor-pointer"
            >
              {savingKey ? "保存中…" : "保存"}
            </button>
            {eng.hasApiKey && (
              <button
                type="button"
                disabled={savingKey}
                onClick={() => void handleSaveKey(eng.id, null)}
                className="px-2.5 py-1.5 rounded-lg text-[#8A8F98] hover:text-[#18191B] text-xs cursor-pointer"
              >
                清除
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-7 py-6 max-w-2xl space-y-6 text-xs">
      <div className="flex items-center justify-between">
        <span className="text-[#8A8F98]">已就绪 {readyEngines.length} 个本地引擎</span>
        <button
          type="button"
          onClick={handleScan}
          disabled={scanning}
          className="px-3 py-1.5 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] hover:bg-[#EFF1F5] text-[#18191B] disabled:opacity-50 transition cursor-pointer"
        >
          {scanning ? "扫描中…" : "重新扫描"}
        </button>
      </div>

      {feedback && (
        <div className="px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] text-[#18191B]">
          {feedback}
        </div>
      )}

      {readyEngines.length > 0 && (
        <div className="divide-y divide-[#ECEDF0] border-t border-b border-[#ECEDF0]">
          {readyEngines.map((eng) => renderRow(eng, true))}
        </div>
      )}

      {otherEngines.length > 0 && (
        <div className="space-y-2 pt-2">
          <div className="text-[#8A8F98]">其他引擎</div>
          <div className="divide-y divide-[#ECEDF0] border-t border-b border-[#ECEDF0]">
            {otherEngines.map((eng) => renderRow(eng, false))}
          </div>
        </div>
      )}
    </div>
  );
}
