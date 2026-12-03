import { useEffect, useMemo, useState } from "react";
import { api } from "../api.ts";
import type { AgentRecord, EngineInfo, ModelOption } from "../../../src/shared/types.ts";
import { ArrowRightIcon } from "./Icons.tsx";

interface OnboardingViewProps {
  engines: EngineInfo[];
  existingAssistant?: AgentRecord | null;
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
  const [engineId, setEngineId] = useState(existingAssistant?.engine ?? defaultEngine?.id ?? "claude");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<ModelOption[]>(defaultEngine?.models ?? []);
  const [modelId, setModelId] = useState<string>(() => {
    if (existingAssistant?.model) return existingAssistant.model;
    const def = defaultEngine?.models.find((m) => m.isDefault) ?? defaultEngine?.models[0];
    return def?.id ?? "";
  });
  const [submitting, setSubmitting] = useState(false);
  const [probingKey, setProbingKey] = useState(false);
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
    try {
      await onSetupAssistant({
        name: name.trim() || "助手",
        engine: engineId,
        model: modelId.trim() || null,
        apiKey: apiKey.trim() || null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "初始化主助手失败");
      setSubmitting(false);
    }
  };

  return (
    <main className="flex-1 flex flex-col items-center justify-center px-6 py-12 bg-[#FAFAFA] min-w-0">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-[440px] rounded-xl border border-[#E5E5E7] bg-[#FFFFFF] p-7 space-y-5 shadow-[0_1px_3px_rgba(0,0,0,0.03)]"
      >
        <div className="space-y-1.5">
          <div className="flex items-center justify-between font-mono text-[11px] text-[#787880]">
            <span>raft-lite</span>
            <span>127.0.0.1 · 数据仅存本机</span>
          </div>
          <h1 className="text-base font-semibold text-[#141416] pt-1">
            {existingAssistant ? "调整全局主助手配置" : "配置你的全局主助手"}
          </h1>
          <p className="text-xs text-[#52525B] leading-relaxed">
            启动后直接与主助手对话，即可让它帮你招募其他 Agent、创建项目频道、拆解并跟进任务。
          </p>
        </div>

        <div className="space-y-3.5 text-xs">
          {/* 1. Engine Selector */}
          <div>
            <label className="block text-[#52525B] mb-1.5 font-medium">
              本地引擎
            </label>
            <select
              value={engineId}
              onChange={(e) => setEngineId(e.target.value)}
              className="w-full px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] text-[#141416] outline-none focus:border-[#141416]"
            >
              {selectableEngines.map((eng) => (
                <option key={eng.id} value={eng.id}>
                  {eng.name} ({eng.id}) — {eng.authenticated ? "已就绪" : eng.available ? "需密钥或登录" : "未安装"}
                </option>
              ))}
            </select>
          </div>

          {/* 2. Optional Local API Key */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[#52525B] font-medium">
                API Key
                <span className="text-[#787880] font-normal ml-1">
                  ({currentEngine?.apiKeyEnv ?? "已登录 CLI 可留空"})
                </span>
              </label>
              {apiKey.trim() && (
                <button
                  type="button"
                  onClick={handleApplyKeyAndLoadModels}
                  disabled={probingKey}
                  className="font-mono text-[11px] text-[#141416] underline cursor-pointer disabled:opacity-50"
                >
                  {probingKey ? "读取模型中…" : "验证并加载模型"}
                </button>
              )}
            </div>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                currentEngine?.hasApiKey
                  ? "本机已保存密钥（留空则沿用，输入新值可覆盖）"
                  : currentEngine?.authenticated
                    ? "当前引擎已登录，可留空直接使用"
                    : `粘贴 ${currentEngine?.apiKeyEnv ?? "API Key"}（仅 0600 权限保存在 ~/.raftlite）`
              }
              className="w-full px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] font-mono text-xs text-[#141416] outline-none focus:border-[#141416]"
            />
          </div>

          {/* 3. Model + Name */}
          <div className="grid grid-cols-12 gap-3">
            <div className="col-span-4">
              <label className="block text-[#52525B] mb-1.5 font-medium">
                助手名称
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] text-[#141416] outline-none focus:border-[#141416]"
              />
            </div>

            <div className="col-span-8">
              <label className="block text-[#52525B] mb-1.5 font-medium">
                模型（可选）
              </label>
              {models.length > 0 ? (
                <select
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  className="w-full px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] font-mono text-[11.5px] text-[#141416] outline-none focus:border-[#141416]"
                >
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  placeholder="默认模型（可留空）"
                  className="w-full px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] font-mono text-[11.5px] text-[#141416] outline-none focus:border-[#141416]"
                />
              )}
            </div>
          </div>
        </div>

        {error && (
          <div className="px-3 py-2 rounded-md border border-[#E5E5E7] bg-[#FAFAFA] text-xs text-[#B91C1C]">
            {error}
          </div>
        )}

        <div className="flex items-center gap-2.5">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="py-2.5 px-4 rounded-md border border-[#E5E5E7] bg-[#FFFFFF] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] text-xs font-medium transition cursor-pointer"
            >
              返回工作台
            </button>
          )}
          <button
            type="submit"
            disabled={submitting || !engineId}
            className="flex-1 py-2.5 px-4 rounded-md bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] disabled:opacity-50 text-xs font-medium flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <span>
              {submitting
                ? "正在保存…"
                : existingAssistant
                  ? "保存主助手配置"
                  : "启动主助手"}
            </span>
            {!submitting && <ArrowRightIcon />}
          </button>
        </div>
      </form>
    </main>
  );
}
