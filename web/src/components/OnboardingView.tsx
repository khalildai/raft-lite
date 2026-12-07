import { useEffect, useMemo, useState } from "react";
import { api } from "../api.ts";
import type { AgentRecord, EngineInfo, ModelOption } from "../../../src/shared/types.ts";
import { ChevronDownIcon } from "./Icons.tsx";

interface OnboardingViewProps {
  engines: EngineInfo[];
  existingAssistant?: AgentRecord | null;
  embedded?: boolean;
  onSetupAssistant: (input: {
    name: string;
    engine: string;
    model: string | null;
    apiKey: string | null;
  }) => Promise<void>;
  onRefreshEngines: () => Promise<EngineInfo[]>;
  onCancel?: () => void;
}

export function OnboardingView({
  engines,
  existingAssistant,
  embedded = false,
  onSetupAssistant,
  onRefreshEngines,
  onCancel,
}: OnboardingViewProps) {
  const installedEngines = useMemo(
    () => engines.filter((e) => e.available),
    [engines],
  );
  const selectableEngines = installedEngines.length > 0 ? installedEngines : engines;

  const defaultEngine = useMemo(() => {
    if (existingAssistant) {
      const matched = engines.find((e) => e.id === existingAssistant.engine);
      if (matched) return matched;
    }
    return (
      selectableEngines.find((e) => e.available && e.authenticated) ??
      selectableEngines[0] ??
      null
    );
  }, [existingAssistant, engines, selectableEngines]);

  const [name, setName] = useState(existingAssistant?.name ?? "助手");
  const [engineId, setEngineId] = useState(
    existingAssistant?.engine ?? defaultEngine?.id ?? "claude",
  );
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<ModelOption[]>(defaultEngine?.models ?? []);
  const [modelId, setModelId] = useState<string>(() => {
    if (existingAssistant?.model) return existingAssistant.model;
    const def = defaultEngine?.models.find((m) => m.isDefault) ?? defaultEngine?.models[0];
    return def?.id ?? "";
  });
  const [submitting, setSubmitting] = useState(false);
  const [probingKey, setProbingKey] = useState(false);
  const [savedNote, setSavedNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!existingAssistant && defaultEngine && !selectableEngines.some((e) => e.id === engineId)) {
      setEngineId(defaultEngine.id);
    }
  }, [defaultEngine, engineId, existingAssistant, selectableEngines]);

  const currentEngine = useMemo(
    () => engines.find((e) => e.id === engineId) ?? null,
    [engines, engineId],
  );

  useEffect(() => {
    const list = currentEngine?.models ?? [];
    setModels(list);
    if (existingAssistant && existingAssistant.engine === engineId && existingAssistant.model) {
      setModelId(existingAssistant.model);
      return;
    }
    const def = list.find((m) => m.isDefault) ?? list[0];
    setModelId(def?.id ?? "");
  }, [currentEngine, engineId, existingAssistant]);

  const handleApplyKeyAndLoadModels = async () => {
    if (!apiKey.trim() || !engineId) return;
    setProbingKey(true);
    setError(null);
    setSavedNote(null);
    try {
      const res = await api.setEngineCredentials(engineId, apiKey.trim());
      setModels(res.engine.models ?? []);
      const def = res.engine.models?.find((m) => m.isDefault) ?? res.engine.models?.[0];
      if (def) setModelId(def.id);
      await onRefreshEngines();
    } catch (err) {
      setError(err instanceof Error ? err.message : "校验密钥失败");
    } finally {
      setProbingKey(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!engineId || submitting) return;
    setSubmitting(true);
    setError(null);
    setSavedNote(null);
    try {
      await onSetupAssistant({
        name: name.trim() || "助手",
        engine: engineId,
        model: modelId.trim() || null,
        apiKey: apiKey.trim() || null,
      });
      if (embedded) {
        setSavedNote("已保存");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSubmitting(false);
    }
  };

  const formBody = (
    <form
      onSubmit={handleSubmit}
      className={
        embedded
          ? "px-7 py-6 max-w-lg space-y-5 text-xs"
          : "w-full max-w-[420px] minimal-surface p-7 space-y-5 text-xs"
      }
    >
      {!embedded && (
        <div className="space-y-1">
          <h1 className="text-base font-semibold text-[#18191B]">初始化主助手</h1>
          <p className="text-xs text-[#8A8F98]">选择一个本地引擎以启动工作台</p>
        </div>
      )}

      <div className="space-y-4">
        <div>
          <label className="block text-[#8A8F98] mb-1.5">引擎</label>
          <div className="relative">
            <select
              value={engineId}
              onChange={(e) => setEngineId(e.target.value)}
              className="w-full appearance-none px-3 py-2 pr-8 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] text-[#18191B] outline-none focus:bg-[#FFFFFF] focus:border-[#18191B] cursor-pointer"
            >
              {selectableEngines.map((eng) => (
                <option key={eng.id} value={eng.id}>
                  {eng.name} ({eng.authenticated ? "就绪" : eng.available ? "待配置" : "未安装"})
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8A8F98]">
              <ChevronDownIcon />
            </span>
          </div>
        </div>

        {(!currentEngine?.authenticated || apiKey.trim().length > 0) && (
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[#8A8F98]">API Key</label>
              {apiKey.trim() && (
                <button
                  type="button"
                  onClick={handleApplyKeyAndLoadModels}
                  disabled={probingKey}
                  className="text-[11px] text-[#18191B] underline cursor-pointer disabled:opacity-50"
                >
                  {probingKey ? "验证中…" : "加载模型"}
                </button>
              )}
            </div>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={`输入 ${currentEngine?.apiKeyEnv ?? "API Key"}`}
              className="w-full px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] font-mono text-xs text-[#18191B] outline-none focus:bg-[#FFFFFF] focus:border-[#18191B]"
            />
          </div>
        )}

        <div className="grid grid-cols-12 gap-3">
          <div className="col-span-4">
            <label className="block text-[#8A8F98] mb-1.5">名称</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] text-[#18191B] outline-none focus:bg-[#FFFFFF] focus:border-[#18191B]"
            />
          </div>

          <div className="col-span-8">
            <label className="block text-[#8A8F98] mb-1.5">模型</label>
            {models.length > 0 ? (
              <div className="relative">
                <select
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  className="w-full appearance-none px-3 py-2 pr-8 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] font-mono text-[11.5px] text-[#18191B] outline-none focus:bg-[#FFFFFF] focus:border-[#18191B] cursor-pointer"
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                    </option>
                  ))}
                </select>
                <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8A8F98]">
                  <ChevronDownIcon />
                </span>
              </div>
            ) : (
              <input
                type="text"
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                placeholder="默认模型"
                className="w-full px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] font-mono text-[11.5px] text-[#18191B] outline-none focus:bg-[#FFFFFF] focus:border-[#18191B]"
              />
            )}
          </div>
        </div>
      </div>

      {error && (
        <div className="px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] text-[#B91C1C]">
          {error}
        </div>
      )}

      <div className="flex items-center gap-2.5 pt-1">
        {onCancel && !embedded && (
          <button
            type="button"
            onClick={onCancel}
            className="py-2 px-3.5 rounded-lg text-[#52565E] hover:text-[#18191B] hover:bg-[#EFF1F5] transition cursor-pointer"
          >
            返回
          </button>
        )}
        <button
          type="submit"
          disabled={submitting || !engineId}
          className="py-2 px-4 rounded-lg bg-[#18191B] text-[#FFFFFF] hover:opacity-90 disabled:opacity-40 font-medium transition cursor-pointer"
        >
          {submitting ? "保存中…" : embedded ? "保存" : "进入工作台"}
        </button>
        {savedNote && <span className="text-[#8A8F98]">{savedNote}</span>}
      </div>
    </form>
  );

  if (embedded) {
    return <div className="flex-1 min-h-0 overflow-y-auto">{formBody}</div>;
  }

  return (
    <main className="flex-1 flex flex-col items-center justify-center px-6 py-10 min-w-0">
      {formBody}
    </main>
  );
}
