import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import type { AgentRecord, EngineInfo, ModelOption } from "../../../src/shared/types.ts";
import { AgentStatusDot, ChevronDownIcon, PlusIcon } from "./Icons.tsx";

interface AgentsViewProps {
  agents: AgentRecord[];
  engines: EngineInfo[];
  selectedAgentId: string | null;
  initialEngineId?: string | null;
  defaultWorkdirHint?: string;
  onSelectAgent: (agentId: string | null) => void;
  onSaveAgent: (
    mode: "create" | "edit",
    agentId: string | null,
    payload: {
      name: string;
      handle?: string;
      engine: string;
      model: string | null;
      workdir: string;
      rolePrompt: string;
    },
  ) => Promise<AgentRecord>;
  onStopAgent?: (agentId: string) => Promise<void>;
  onResetSession: (agentId: string) => Promise<void>;
  onDeleteAgent: (agentId: string) => Promise<void>;
  onRefreshAgents: () => Promise<void>;
}

const FALLBACK_ENGINE_IDS = ["claude", "codex", "kimi", "opencode"];

function slugifyPreview(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function formatByteSize(text?: string): string {
  if (!text) return "0 B";
  const bytes = new TextEncoder().encode(text).length;
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function AgentsView({
  agents,
  engines,
  selectedAgentId,
  initialEngineId,
  defaultWorkdirHint,
  onSelectAgent,
  onSaveAgent,
  onStopAgent,
  onResetSession,
  onDeleteAgent,
  onRefreshAgents,
}: AgentsViewProps) {
  const workerAgents = useMemo(() => agents.filter((a) => !a.isAssistant), [agents]);

  const editingAgent = useMemo(
    () => (selectedAgentId ? workerAgents.find((a) => a.id === selectedAgentId) ?? null : null),
    [workerAgents, selectedAgentId],
  );

  const orderedEngines = useMemo(() => {
    if (engines.length === 0) {
      return FALLBACK_ENGINE_IDS.map(
        (id): EngineInfo => ({
          id,
          name: id,
          available: true,
          authenticated: true,
          models: [],
        }),
      );
    }
    return [...engines].sort((a, b) => {
      const scoreA = (a.available ? 2 : 0) + (a.authenticated ? 1 : 0);
      const scoreB = (b.available ? 2 : 0) + (b.authenticated ? 1 : 0);
      return scoreB - scoreA;
    });
  }, [engines]);

  const pickDefaultEngine = () => {
    if (initialEngineId) return initialEngineId;
    const ready = orderedEngines.find((e) => e.available && e.authenticated);
    return ready?.id ?? orderedEngines[0]?.id ?? "claude";
  };

  const [name, setName] = useState("");
  const [handleInput, setHandleInput] = useState("");
  const [engine, setEngine] = useState(pickDefaultEngine);
  const [model, setModel] = useState("");
  const [workdir, setWorkdir] = useState(defaultWorkdirHint || "");
  const [rolePrompt, setRolePrompt] = useState("");

  const [fetchedModels, setFetchedModels] = useState<Record<string, ModelOption[]>>({});
  const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
  const modelBoxRef = useRef<HTMLDivElement | null>(null);

  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [refreshingMem, setRefreshingMem] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setConfirmDelete(false);
    setStatusMessage(null);
    setErrorMessage(null);

    if (editingAgent) {
      setName(editingAgent.name);
      setHandleInput(editingAgent.handle);
      setEngine(editingAgent.engine);
      setModel(editingAgent.model ?? "");
      setWorkdir(editingAgent.workdir);
      setRolePrompt(editingAgent.rolePrompt ?? "");
    } else {
      const defEng = pickDefaultEngine();
      setName("");
      setHandleInput("");
      setEngine(defEng);
      setModel("");
      setWorkdir(defaultWorkdirHint && defaultWorkdirHint !== "~" ? defaultWorkdirHint : "");
      setRolePrompt(
        "你是团队协作工程师。\n- 围绕自己的职责边界直接解决问题，群内回复保持精炼清晰。\n- 涉及代码修改或验证前，先认领对应任务并记录关键验证结果。",
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingAgent?.id, selectedAgentId, initialEngineId]);

  useEffect(() => {
    if (!engine) return;
    let cancelled = false;
    api
      .listEngineModels(engine)
      .then((models) => {
        if (!cancelled && models.length > 0) {
          setFetchedModels((prev) => ({ ...prev, [engine]: models }));
        }
      })
      .catch(() => {
        // Fallback
      });
    return () => {
      cancelled = true;
    };
  }, [engine]);

  useEffect(() => {
    const onDocClick = (ev: MouseEvent) => {
      if (modelBoxRef.current && !modelBoxRef.current.contains(ev.target as Node)) {
        setModelDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const availableModels = useMemo(() => {
    const fromFetch = fetchedModels[engine];
    if (fromFetch && fromFetch.length > 0) return fromFetch;
    const found = engines.find((e) => e.id === engine);
    return found?.models ?? [];
  }, [engine, engines, fetchedModels]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    if (!name.trim()) {
      setErrorMessage("请填写名称");
      return;
    }
    if (!engine.trim()) {
      setErrorMessage("请选择引擎");
      return;
    }

    setSaving(true);
    try {
      const saved = await onSaveAgent(editingAgent ? "edit" : "create", editingAgent?.id ?? null, {
        name: name.trim(),
        handle: editingAgent ? undefined : handleInput.trim() || undefined,
        engine: engine.trim(),
        model: model.trim() ? model.trim() : null,
        workdir: workdir.trim(),
        rolePrompt,
      });
      setStatusMessage("已保存");
      if (!editingAgent) {
        onSelectAgent(saved.id);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!editingAgent || resetting) return;
    setErrorMessage(null);
    setStatusMessage(null);
    setResetting(true);
    try {
      await onResetSession(editingAgent.id);
      setStatusMessage("会话已重置");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "重置失败");
    } finally {
      setResetting(false);
    }
  };

  const handleDelete = async () => {
    if (!editingAgent || deleting) return;
    setErrorMessage(null);
    setDeleting(true);
    try {
      await onDeleteAgent(editingAgent.id);
      setConfirmDelete(false);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  const handleRefreshMemory = async () => {
    if (refreshingMem) return;
    setRefreshingMem(true);
    try {
      await onRefreshAgents();
    } finally {
      setRefreshingMem(false);
    }
  };

  const engineOptions = useMemo(() => {
    const exists = orderedEngines.some((e) => e.id === engine);
    if (exists || !engine) return orderedEngines;
    return [
      ...orderedEngines,
      {
        id: engine,
        name: engine,
        available: true,
        authenticated: true,
        models: [],
      },
    ];
  }, [orderedEngines, engine]);

  return (
    <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
      {/* Left Agent List */}
      <div className="w-full md:w-[216px] shrink-0 border-b md:border-b-0 md:border-r border-[#ECEDF0] p-3 flex flex-col gap-2 min-h-0">
        <button
          type="button"
          onClick={() => onSelectAgent(null)}
          className={`w-full px-3 py-2 rounded-lg text-xs font-medium flex items-center justify-center gap-1.5 transition cursor-pointer ${
            !editingAgent
              ? "bg-[#18191B] text-[#FFFFFF]"
              : "bg-[#F7F8FA] border border-[#ECEDF0] text-[#18191B] hover:bg-[#EFF1F5]"
          }`}
        >
          <PlusIcon className="w-3.5 h-3.5" />
          <span>新建成员</span>
        </button>

        <div className="flex-1 overflow-y-auto space-y-0.5">
          {workerAgents.map((ag) => {
            const selected = editingAgent?.id === ag.id;
            return (
              <button
                key={ag.id}
                type="button"
                onClick={() => onSelectAgent(ag.id)}
                className={`w-full text-left px-3 py-2 rounded-lg flex items-center justify-between gap-2 text-xs transition cursor-pointer ${
                  selected
                    ? "bg-[#EFF1F5] text-[#18191B] font-medium"
                    : "text-[#52565E] hover:bg-[#F7F8FA] hover:text-[#18191B]"
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <span className="truncate">{ag.name}</span>
                  <AgentStatusDot status={ag.status} onlyActive />
                </span>
                <span className="font-mono text-[11px] text-[#8A8F98] shrink-0">@{ag.handle}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Editor */}
      <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-w-0 min-h-0">
        <div className="flex-1 min-h-0 overflow-y-auto px-7 py-6 max-w-2xl space-y-5 text-xs">
          <div className="flex items-center justify-between gap-3 pb-1">
            <h2 className="text-sm font-semibold text-[#18191B]">
              {editingAgent ? editingAgent.name : "新建成员"}
            </h2>

            <div className="flex items-center gap-2">
              {statusMessage && <span className="text-[#8A8F98]">{statusMessage}</span>}
              {editingAgent && (
                <>
                  {editingAgent.status === "working" && onStopAgent && (
                    <button
                      type="button"
                      onClick={() => void onStopAgent(editingAgent.id)}
                      className="px-2.5 py-1.5 rounded-lg border border-[#18191B] text-[#18191B] hover:bg-[#EFF1F5] transition cursor-pointer"
                    >
                      停止
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleReset}
                    disabled={resetting}
                    className="px-2.5 py-1.5 rounded-lg text-[#52565E] hover:text-[#18191B] hover:bg-[#EFF1F5] disabled:opacity-50 transition cursor-pointer"
                  >
                    {resetting ? "重置中…" : "重置会话"}
                  </button>

                  {!confirmDelete ? (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="px-2.5 py-1.5 rounded-lg text-[#8A8F98] hover:text-[#B91C1C] hover:bg-[#EFF1F5] transition cursor-pointer"
                    >
                      删除
                    </button>
                  ) : (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={handleDelete}
                        disabled={deleting}
                        className="px-2.5 py-1.5 rounded-lg bg-[#18191B] text-[#FFFFFF] font-medium cursor-pointer"
                      >
                        {deleting ? "删除中…" : "确认删除"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="px-2 py-1.5 rounded-lg text-[#8A8F98] hover:text-[#18191B] cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  )}
                </>
              )}

              <button
                type="submit"
                disabled={saving}
                className="px-3.5 py-1.5 rounded-lg bg-[#18191B] text-[#FFFFFF] hover:opacity-90 disabled:opacity-40 font-medium transition cursor-pointer"
              >
                {saving ? "保存中…" : editingAgent ? "保存" : "创建"}
              </button>
            </div>
          </div>

          {errorMessage && (
            <div className="px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] text-[#B91C1C]">
              {errorMessage}
            </div>
          )}

          {editingAgent?.lastError && (
            <div className="px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] text-[#B91C1C] font-mono text-[11px]">
              {editingAgent.lastError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[#8A8F98] mb-1.5">名称</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="阿杰"
                className="w-full px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] focus:bg-[#FFFFFF] focus:border-[#18191B] text-[#18191B] outline-none transition"
              />
            </div>

            <div>
              <label className="block text-[#8A8F98] mb-1.5">标识 (@handle)</label>
              <div className="flex items-center px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] focus-within:bg-[#FFFFFF] focus-within:border-[#18191B] transition">
                <span className="font-mono text-[#8A8F98] mr-1">@</span>
                {editingAgent ? (
                  <span className="font-mono text-[#8A8F98] select-all">{editingAgent.handle}</span>
                ) : (
                  <input
                    type="text"
                    value={handleInput}
                    onChange={(e) => setHandleInput(e.target.value)}
                    placeholder={slugifyPreview(name) || "自动生成"}
                    className="flex-1 bg-transparent font-mono text-[#18191B] outline-none min-w-0"
                  />
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[#8A8F98] mb-1.5">引擎</label>
              <div className="relative">
                <select
                  value={engine}
                  onChange={(e) => {
                    setEngine(e.target.value);
                    setModel("");
                  }}
                  className="w-full appearance-none px-3 py-2 pr-8 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] focus:bg-[#FFFFFF] focus:border-[#18191B] text-[#18191B] outline-none transition cursor-pointer"
                >
                  {engineOptions.map((eng) => {
                    const readyTag =
                      eng.available && eng.authenticated
                        ? "就绪"
                        : eng.available
                          ? "待登录"
                          : "未安装";
                    return (
                      <option key={eng.id} value={eng.id}>
                        {eng.name || eng.id} ({readyTag})
                      </option>
                    );
                  })}
                </select>
                <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8A8F98]">
                  <ChevronDownIcon />
                </span>
              </div>
            </div>

            <div ref={modelBoxRef} className="relative">
              <label className="block text-[#8A8F98] mb-1.5">模型</label>
              <div className="flex items-center rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] focus-within:bg-[#FFFFFF] focus-within:border-[#18191B] transition">
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  onFocus={() => {
                    if (availableModels.length > 0) setModelDropdownOpen(true);
                  }}
                  placeholder="默认模型"
                  className="flex-1 px-3 py-2 bg-transparent font-mono text-[#18191B] outline-none min-w-0"
                />
                {availableModels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setModelDropdownOpen((v) => !v)}
                    className="px-2.5 py-2 text-[#8A8F98] hover:text-[#18191B] cursor-pointer"
                  >
                    <ChevronDownIcon />
                  </button>
                )}
              </div>

              {modelDropdownOpen && availableModels.length > 0 && (
                <div className="absolute z-30 left-0 right-0 mt-1 max-h-52 overflow-y-auto rounded-xl bg-[#FFFFFF] border border-[#ECEDF0] p-1 shadow-[0_8px_24px_rgba(15,23,42,0.08)]">
                  <button
                    type="button"
                    onClick={() => {
                      setModel("");
                      setModelDropdownOpen(false);
                    }}
                    className="w-full px-3 py-1.5 rounded-lg text-left hover:bg-[#F7F8FA] text-[#52565E] cursor-pointer"
                  >
                    默认模型
                  </button>
                  {availableModels.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setModel(m.id);
                        setModelDropdownOpen(false);
                      }}
                      className={`w-full px-3 py-1.5 rounded-lg text-left font-mono truncate hover:bg-[#F7F8FA] cursor-pointer ${
                        model === m.id ? "bg-[#EFF1F5] font-medium text-[#18191B]" : "text-[#18191B]"
                      }`}
                    >
                      {m.id}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="block text-[#8A8F98] mb-1.5">默认工作目录</label>
            <input
              type="text"
              value={workdir}
              onChange={(e) => setWorkdir(e.target.value)}
              placeholder="可选，留空使用专属目录"
              className="w-full px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] focus:bg-[#FFFFFF] focus:border-[#18191B] font-mono text-[#18191B] outline-none transition"
            />
          </div>

          <div>
            <label className="block text-[#8A8F98] mb-1.5">职责设定 (ROLE.md)</label>
            <textarea
              rows={7}
              value={rolePrompt}
              onChange={(e) => setRolePrompt(e.target.value)}
              className="w-full p-3 rounded-xl bg-[#F7F8FA] border border-[#ECEDF0] focus:bg-[#FFFFFF] focus:border-[#18191B] font-mono text-[12px] text-[#18191B] leading-relaxed outline-none transition resize-y"
            />
          </div>

          {editingAgent && (
            <div>
              <div className="flex items-center justify-between text-[#8A8F98] mb-1.5">
                <span>长期记忆 (MEMORY.md)</span>
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <span>{formatByteSize(editingAgent.memoryPreview)}</span>
                  <button
                    type="button"
                    onClick={handleRefreshMemory}
                    className="hover:text-[#18191B] cursor-pointer"
                  >
                    {refreshingMem ? "刷新中" : "刷新"}
                  </button>
                </div>
              </div>
              <div className="p-3 rounded-xl bg-[#F7F8FA] border border-[#ECEDF0] font-mono text-[11.5px] text-[#52565E] leading-relaxed whitespace-pre-wrap max-h-44 overflow-y-auto">
                {editingAgent.memoryPreview?.trim() || "暂无内容"}
              </div>
            </div>
          )}
        </div>
      </form>
    </div>
  );
}
