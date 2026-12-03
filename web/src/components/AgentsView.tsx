import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import type { AgentRecord, EngineInfo, ModelOption } from "../../../src/shared/types.ts";
import { AgentStatusDot, ChevronDownIcon } from "./Icons.tsx";

interface AgentsViewProps {
  agents: AgentRecord[];
  engines: EngineInfo[];
  selectedAgentId: string | null; // null = create mode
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

function summarizeRole(agent: AgentRecord): string {
  if (agent.rolePrompt) {
    const lines = agent.rolePrompt
      .split("\n")
      .map((l) => l.replace(/^[-*#\s]+/, "").trim())
      .filter((l) => l && !l.startsWith("你是"));
    if (lines[0]) return lines[0];
  }
  return agent.workdir;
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
  const editingAgent = useMemo(
    () => (selectedAgentId ? agents.find((a) => a.id === selectedAgentId) ?? null : null),
    [agents, selectedAgentId],
  );

  // Ordered engines: ready first, then installed, then others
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
  const [workdir, setWorkdir] = useState(defaultWorkdirHint || "~");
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

  // Populate form whenever selectedAgentId changes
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

  // Fetch models for currently selected engine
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
        // Fallback to engine.models from bootstrap
      });
    return () => {
      cancelled = true;
    };
  }, [engine]);

  // Close model dropdown on outside click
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

  const previewHandle = editingAgent
    ? editingAgent.handle
    : slugifyPreview(handleInput || name) || "<handle>";

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    if (!name.trim()) {
      setErrorMessage("请填写 Agent 名称");
      return;
    }
    if (!engine.trim()) {
      setErrorMessage("请选择绑定的本地引擎");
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
      setStatusMessage(editingAgent ? "已保存修改" : `已创建 @${saved.handle}`);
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
      setStatusMessage("会话上下文已重置");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "重置会话失败");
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

  // Ensure current engine appears in select even if custom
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
    <main className="flex-1 flex min-w-0 bg-[#FFFFFF]">
      {/* Left Agent Roster Sub-Column (220px) */}
      <div className="w-[220px] shrink-0 border-r border-[#E5E5E7] flex flex-col text-xs bg-[#FFFFFF]">
        <div className="h-[48px] shrink-0 px-4 border-b border-[#E5E5E7] flex items-center justify-between">
          <span className="font-medium text-sm text-[#141416]">Agents ({agents.length})</span>
          <button
            type="button"
            onClick={() => onSelectAgent(null)}
            className={`px-2 py-0.5 rounded border text-xs transition cursor-pointer ${
              !editingAgent
                ? "bg-[#141416] text-[#FFFFFF] border-[#141416]"
                : "border-[#E5E5E7] text-[#141416] hover:bg-[#FAFAFA]"
            }`}
          >
            + 新建
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {agents.length === 0 ? (
            <div className="p-3 text-[#787880] leading-relaxed">
              暂无 Agent，在右侧填写名称与引擎即可创建。
            </div>
          ) : (
            agents.map((ag) => {
              const selected = editingAgent?.id === ag.id;
              return (
                <button
                  key={ag.id}
                  type="button"
                  onClick={() => onSelectAgent(ag.id)}
                  className={`w-full text-left p-2.5 rounded-lg space-y-1 transition cursor-pointer ${
                    selected
                      ? "bg-[#FAFAFA] border border-[#E5E5E7]"
                      : "border border-transparent hover:bg-[#FAFAFA]"
                  }`}
                >
                  <div className="font-medium text-[13px] text-[#141416] flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 truncate">
                      <AgentStatusDot status={ag.status} />
                      <span className="truncate">{ag.name}</span>
                    </span>
                    <span className="font-mono text-[11px] text-[#787880] shrink-0">
                      @{ag.handle}
                    </span>
                  </div>
                  <div className="text-[#787880] truncate">
                    {summarizeRole(ag)} · <span className="font-mono">{ag.engine}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Agent Configuration Form */}
      <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-w-0">
        <header className="h-[48px] shrink-0 px-6 border-b border-[#E5E5E7] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-medium text-sm text-[#141416] truncate">
              {editingAgent ? `编辑 Agent · ${editingAgent.name}` : "新建 Agent"}
            </span>
            {editingAgent?.sessionId && (
              <span className="font-mono text-[11px] text-[#787880] truncate">
                session: {editingAgent.sessionId.slice(0, 12)}
              </span>
            )}
            {statusMessage && (
              <span className="text-xs text-[#787880] font-mono">{statusMessage}</span>
            )}
          </div>

          <div className="flex items-center gap-2 text-xs shrink-0">
            {editingAgent && (
              <>
                {editingAgent.status === "working" && onStopAgent && (
                  <button
                    type="button"
                    onClick={() => void onStopAgent(editingAgent.id)}
                    className="px-2.5 py-1 rounded-md border border-[#141416] text-[#141416] hover:bg-[#F4F4F5] font-medium transition cursor-pointer"
                  >
                    停止当前回合
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleReset}
                  disabled={resetting}
                  className="px-2.5 py-1 rounded-md border border-[#E5E5E7] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] disabled:opacity-50 transition cursor-pointer"
                >
                  {resetting ? "重置中…" : "重置会话"}
                </button>

                {!confirmDelete ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="px-2.5 py-1 rounded-md border border-[#E5E5E7] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
                  >
                    删除
                  </button>
                ) : (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleDelete}
                      disabled={deleting}
                      className="px-2.5 py-1 rounded-md bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] font-medium transition cursor-pointer"
                    >
                      {deleting ? "删除中…" : "确认删除"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="px-2 py-1 rounded-md border border-[#E5E5E7] text-[#787880] hover:text-[#141416] transition cursor-pointer"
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
              className="px-3 py-1 rounded-md bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] disabled:opacity-50 font-medium transition cursor-pointer"
            >
              {saving ? "保存中…" : editingAgent ? "保存" : "创建 Agent"}
            </button>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto px-8 py-6 max-w-2xl space-y-5 text-xs">
          {errorMessage && (
            <div className="px-3 py-2 rounded-md border border-[#E5E5E7] bg-[#FAFAFA] text-[#B91C1C]">
              {errorMessage}
            </div>
          )}

          {editingAgent?.lastError && (
            <div className="px-3 py-2 rounded-md border border-[#E5E5E7] bg-[#FAFAFA] text-[#B91C1C] font-mono text-[11px]">
              最近执行错误: {editingAgent.lastError}
            </div>
          )}

          {/* Row 1: Name & @handle */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-[#787880] mb-1.5">显示名称</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：阿杰 / 老周 / Reviewer"
                className="w-full px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] focus:border-[#141416] text-[#141416] outline-none transition"
              />
            </div>

            <div>
              <label className="block text-[#787880] mb-1.5">调用标识 (@handle)</label>
              <div className="flex items-center px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] focus-within:border-[#141416] transition">
                <span className="font-mono text-[#787880] mr-1">@</span>
                {editingAgent ? (
                  <span className="font-mono text-[#787880] select-all">{editingAgent.handle}</span>
                ) : (
                  <input
                    type="text"
                    value={handleInput}
                    onChange={(e) => setHandleInput(e.target.value)}
                    placeholder={slugifyPreview(name) || "ajie（留空自动生成）"}
                    className="flex-1 bg-transparent font-mono text-[#141416] outline-none min-w-0"
                  />
                )}
              </div>
            </div>
          </div>

          {/* Row 2: Engine & Model */}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-[#787880] mb-1.5">绑定本地引擎</label>
              <div className="relative">
                <select
                  value={engine}
                  onChange={(e) => {
                    setEngine(e.target.value);
                    setModel("");
                  }}
                  className="w-full appearance-none px-3 py-2 pr-8 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] focus:border-[#141416] font-mono text-[#141416] outline-none transition cursor-pointer"
                >
                  {engineOptions.map((eng) => {
                    const readyTag =
                      eng.available && eng.authenticated
                        ? "就绪"
                        : eng.available
                          ? "未登录"
                          : "未安装";
                    return (
                      <option key={eng.id} value={eng.id}>
                        {eng.id} — {eng.name || eng.id} ({readyTag})
                      </option>
                    );
                  })}
                </select>
                <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#787880]">
                  <ChevronDownIcon />
                </span>
              </div>
            </div>

            <div ref={modelBoxRef} className="relative">
              <label className="block text-[#787880] mb-1.5">
                模型（可选下拉或直接输入模型名）
              </label>
              <div className="flex items-center rounded-md bg-[#FAFAFA] border border-[#E5E5E7] focus-within:border-[#141416] transition">
                <input
                  type="text"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  onFocus={() => {
                    if (availableModels.length > 0) setModelDropdownOpen(true);
                  }}
                  placeholder="留空使用引擎默认模型"
                  className="flex-1 px-3 py-2 bg-transparent font-mono text-[#141416] outline-none min-w-0"
                />
                {availableModels.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setModelDropdownOpen((v) => !v)}
                    className="px-2.5 py-2 text-[#787880] hover:text-[#141416] cursor-pointer"
                    title="展开可选模型"
                  >
                    <ChevronDownIcon />
                  </button>
                )}
              </div>

              {modelDropdownOpen && availableModels.length > 0 && (
                <div className="absolute z-30 left-0 right-0 mt-1 max-h-52 overflow-y-auto rounded-md bg-[#FFFFFF] border border-[#E5E5E7] divide-y divide-[#E5E5E7] shadow-sm">
                  <button
                    type="button"
                    onClick={() => {
                      setModel("");
                      setModelDropdownOpen(false);
                    }}
                    className="w-full px-3 py-2 text-left flex items-center justify-between hover:bg-[#F4F4F5] text-[#52525B] cursor-pointer"
                  >
                    <span>默认模型（跟随引擎设置）</span>
                    <span className="font-mono text-[11px] text-[#787880]">default</span>
                  </button>
                  {availableModels.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setModel(m.id);
                        setModelDropdownOpen(false);
                      }}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between hover:bg-[#F4F4F5] cursor-pointer ${
                        model === m.id ? "bg-[#FAFAFA] font-medium text-[#141416]" : "text-[#141416]"
                      }`}
                    >
                      <span className="font-mono truncate">{m.id}</span>
                      {m.isDefault && (
                        <span className="font-mono text-[10px] text-[#787880] ml-2 shrink-0">
                          默认
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Row 3: Default Workdir */}
          <div>
            <label className="block text-[#787880] mb-1.5">默认工作目录（可在频道中覆盖）</label>
            <input
              type="text"
              value={workdir}
              onChange={(e) => setWorkdir(e.target.value)}
              placeholder="留空默认使用专属目录 ~/.raftlite/agents/<handle>，或填写本地项目路径"
              className="w-full px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] focus:border-[#141416] font-mono text-[#141416] outline-none transition"
            />
          </div>

          {/* Row 4: ROLE.md */}
          <div>
            <label className="block text-[#787880] mb-1.5">
              人设与职责边界 (写入{" "}
              <span className="font-mono">~/.raftlite/agents/{previewHandle}/ROLE.md</span>)
            </label>
            <textarea
              rows={7}
              value={rolePrompt}
              onChange={(e) => setRolePrompt(e.target.value)}
              placeholder="描述该 Agent 的职责边界、协作约定与交付要求…"
              className="w-full p-3 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] focus:border-[#141416] font-mono text-[#141416] leading-relaxed outline-none transition resize-y"
            />
          </div>

          {/* Row 5: Read-only MEMORY.md Preview */}
          <div>
            <div className="flex items-center justify-between text-[#787880] mb-1.5">
              <span>持久记忆文件 (MEMORY.md · 由 Agent 在协作中自动更新)</span>
              {editingAgent && (
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <span>{formatByteSize(editingAgent.memoryPreview)}</span>
                  <button
                    type="button"
                    onClick={handleRefreshMemory}
                    className="hover:text-[#141416] cursor-pointer"
                  >
                    {refreshingMem ? "刷新中…" : "刷新"}
                  </button>
                </div>
              )}
            </div>
            <div className="p-3 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] font-mono text-[11px] text-[#787880] leading-relaxed whitespace-pre-wrap max-h-48 overflow-y-auto">
              {editingAgent
                ? editingAgent.memoryPreview?.trim() || "暂无持久记忆内容。"
                : `创建后将在 ~/.raftlite/agents/${previewHandle}/MEMORY.md 自动初始化持久记忆索引文件。`}
            </div>
          </div>
        </div>
      </form>
    </main>
  );
}
