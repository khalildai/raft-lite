import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api.ts";
import type { AgentRecord, EngineInfo, ModelOption } from "../../../src/shared/types.ts";
import { AgentStatusDot, ChevronDownIcon, PlusIcon } from "./Icons.tsx";

interface AgentsViewProps {
  agents: AgentRecord[];
  engines: EngineInfo[];
  selectedAgentId: string | null; // null = create mode
  initialEngineId?: string | null;
  defaultWorkdirHint?: string;
  activeChannelName?: string | null;
  onBackToChannel?: (tab: "chat" | "tasks") => void;
  onOpenEngines?: () => void;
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
  activeChannelName,
  onBackToChannel,
  onOpenEngines,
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
        // Fallback to engine.models from bootstrap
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
    <main className="flex-1 nordic-island flex flex-col min-w-0 min-h-0 overflow-hidden">
      {/* Unified Daylight Hall Header */}
      <header className="px-5 py-3 border-b border-[#ECEEF2] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <h1 className="font-semibold text-[15.5px] tracking-tight text-[#1E2024] truncate">
            团队成员 & ROLE.md
          </h1>
          <span className="px-2.5 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[11px] text-[#7C828D]">
            {agents.length} Agents · ~/.raftlite/agents
          </span>
          {statusMessage && (
            <span className="px-2.5 py-0.5 rounded-full bg-[#F1F3F6] font-mono text-[11px] text-[#1E2024]">
              {statusMessage}
            </span>
          )}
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
          <button
            type="button"
            className="px-3 py-1 rounded-full text-xs bg-[#FFFFFF] text-[#1E2024] font-medium shadow-[0_1px_4px_rgba(15,23,42,0.06)] whitespace-nowrap cursor-default"
          >
            团队成员 & ROLE.md
          </button>
          {onOpenEngines && (
            <button
              type="button"
              onClick={onOpenEngines}
              className="px-3 py-1 rounded-full text-xs text-[#7C828D] hover:text-[#1E2024] whitespace-nowrap transition cursor-pointer"
            >
              本地引擎
            </button>
          )}
        </div>
      </header>

      {/* Split Workspace */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        {/* Left Roster Column */}
        <div className="w-full md:w-[238px] shrink-0 border-b md:border-b-0 md:border-r border-[#ECEEF2] p-3.5 flex flex-col gap-2.5 min-h-0">
          <div className="flex items-center justify-between px-1 shrink-0">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#A2A8B4]">
              成员名册 ({agents.length})
            </span>
            <button
              type="button"
              onClick={() => onSelectAgent(null)}
              className={`px-2.5 py-1 rounded-full text-[11px] font-medium inline-flex items-center gap-1 transition cursor-pointer ${
                !editingAgent
                  ? "bg-[#1E2024] text-[#FFFFFF]"
                  : "bg-[#F1F3F6] text-[#4A4F59] hover:text-[#1E2024]"
              }`}
            >
              <PlusIcon className="w-3 h-3" />
              <span>新建</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5">
            {agents.length === 0 ? (
              <div className="rounded-[13px] bg-[#F7F8FA] border border-[#ECEEF2] p-3 text-xs text-[#7C828D] leading-relaxed">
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
                    className={`w-full text-left px-3 py-2.5 rounded-[13px] border space-y-1 transition cursor-pointer ${
                      selected
                        ? "bg-[#1E2024] text-[#FFFFFF] border-[#1E2024] shadow-[0_4px_14px_rgba(30,32,36,0.12)]"
                        : "bg-[#F7F8FA] text-[#1E2024] border-[#ECEEF2] hover:bg-[#F1F3F6]"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-semibold text-[12.5px]">
                      <span className="flex items-center gap-1.5 truncate">
                        <AgentStatusDot status={ag.status} inverted={selected} />
                        <span className="truncate">{ag.name}</span>
                      </span>
                      <span
                        className={`font-mono font-normal text-[10.5px] shrink-0 ${
                          selected ? "text-[#FFFFFF]/72" : "text-[#7C828D]"
                        }`}
                      >
                        @{ag.handle}
                      </span>
                    </div>
                    <div
                      className={`text-[11px] truncate ${
                        selected ? "text-[#FFFFFF]/72" : "text-[#7C828D]"
                      }`}
                    >
                      {summarizeRole(ag)} · <span className="font-mono">{ag.engine}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Form & ROLE.md / MEMORY.md Editor */}
        <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-w-0 min-h-0">
          <div className="px-6 py-3 border-b border-[#ECEEF2] flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="font-semibold text-[14px] text-[#1E2024] truncate">
                {editingAgent ? `${editingAgent.name} (@${editingAgent.handle})` : "招募新 Agent"}
              </span>
              {editingAgent?.sessionId && (
                <span className="px-2 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[10.5px] text-[#7C828D] truncate">
                  session: {editingAgent.sessionId.slice(0, 12)}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 text-xs shrink-0">
              {editingAgent && (
                <>
                  {editingAgent.status === "working" && onStopAgent && (
                    <button
                      type="button"
                      onClick={() => void onStopAgent(editingAgent.id)}
                      className="px-3 py-1.5 rounded-full border border-[#1E2024] text-[#1E2024] hover:bg-[#F1F3F6] font-medium transition cursor-pointer"
                    >
                      停止当前回合
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleReset}
                    disabled={resetting}
                    className="px-3 py-1.5 rounded-full bg-[#F1F3F6] hover:bg-[#E9ECF1] text-[#4A4F59] hover:text-[#1E2024] disabled:opacity-50 transition cursor-pointer"
                  >
                    {resetting ? "重置中…" : "重置会话"}
                  </button>

                  {!editingAgent.isAssistant &&
                    (!confirmDelete ? (
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(true)}
                        className="px-3 py-1.5 rounded-full bg-[#F1F3F6] hover:bg-[#E9ECF1] text-[#4A4F59] hover:text-[#1E2024] transition cursor-pointer"
                      >
                        删除
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleDelete}
                          disabled={deleting}
                          className="px-3 py-1.5 rounded-full bg-[#1E2024] text-[#FFFFFF] font-medium transition cursor-pointer"
                        >
                          {deleting ? "删除中…" : "确认删除"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(false)}
                          className="px-2.5 py-1.5 rounded-full bg-[#F1F3F6] text-[#7C828D] hover:text-[#1E2024] transition cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    ))}
                </>
              )}

              <button
                type="submit"
                disabled={saving}
                className="px-4 py-1.5 rounded-full bg-[#1E2024] text-[#FFFFFF] hover:opacity-90 disabled:opacity-50 font-medium transition cursor-pointer"
              >
                {saving ? "保存中…" : editingAgent ? "保存配置" : "创建 Agent"}
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 max-w-3xl space-y-5 text-xs">
            {errorMessage && (
              <div className="px-3.5 py-2.5 rounded-[12px] border border-[#DDE1E8] bg-[#F7F8FA] text-[#B91C1C]">
                {errorMessage}
              </div>
            )}

            {editingAgent?.lastError && (
              <div className="px-3.5 py-2.5 rounded-[12px] border border-[#DDE1E8] bg-[#F7F8FA] text-[#B91C1C] font-mono text-[11px]">
                最近执行错误: {editingAgent.lastError}
              </div>
            )}

            {/* Row 1: Name & @handle */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[#7C828D] mb-1.5 font-medium">显示名称</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：阿杰 / 老周 / Reviewer"
                  className="w-full px-3.5 py-2.5 rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] focus:bg-[#FFFFFF] focus:border-[#4A4F59] text-[#1E2024] outline-none transition"
                />
              </div>

              <div>
                <label className="block text-[#7C828D] mb-1.5 font-medium">调用标识 (@handle)</label>
                <div className="flex items-center px-3.5 py-2.5 rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] focus-within:bg-[#FFFFFF] focus-within:border-[#4A4F59] transition">
                  <span className="font-mono text-[#7C828D] mr-1">@</span>
                  {editingAgent ? (
                    <span className="font-mono text-[#7C828D] select-all">{editingAgent.handle}</span>
                  ) : (
                    <input
                      type="text"
                      value={handleInput}
                      onChange={(e) => setHandleInput(e.target.value)}
                      placeholder={slugifyPreview(name) || "ajie（留空自动生成）"}
                      className="flex-1 bg-transparent font-mono text-[#1E2024] outline-none min-w-0"
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Row 2: Engine & Model */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[#7C828D] mb-1.5 font-medium">绑定本地引擎</label>
                <div className="relative">
                  <select
                    value={engine}
                    onChange={(e) => {
                      setEngine(e.target.value);
                      setModel("");
                    }}
                    className="w-full appearance-none px-3.5 py-2.5 pr-8 rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] focus:bg-[#FFFFFF] focus:border-[#4A4F59] font-mono text-[#1E2024] outline-none transition cursor-pointer"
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
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[#7C828D]">
                    <ChevronDownIcon />
                  </span>
                </div>
              </div>

              <div ref={modelBoxRef} className="relative">
                <label className="block text-[#7C828D] mb-1.5 font-medium">
                  模型（可选下拉或直接输入）
                </label>
                <div className="flex items-center rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] focus-within:bg-[#FFFFFF] focus-within:border-[#4A4F59] transition">
                  <input
                    type="text"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    onFocus={() => {
                      if (availableModels.length > 0) setModelDropdownOpen(true);
                    }}
                    placeholder="留空使用引擎默认模型"
                    className="flex-1 px-3.5 py-2.5 bg-transparent font-mono text-[#1E2024] outline-none min-w-0"
                  />
                  {availableModels.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setModelDropdownOpen((v) => !v)}
                      className="px-2.5 py-2 text-[#7C828D] hover:text-[#1E2024] cursor-pointer"
                      title="展开可选模型"
                    >
                      <ChevronDownIcon />
                    </button>
                  )}
                </div>

                {modelDropdownOpen && availableModels.length > 0 && (
                  <div className="absolute z-30 left-0 right-0 mt-1.5 max-h-52 overflow-y-auto rounded-[14px] bg-[#FFFFFF] border border-[#DDE1E8] p-1 shadow-[0_8px_26px_rgba(15,23,42,0.08)]">
                    <button
                      type="button"
                      onClick={() => {
                        setModel("");
                        setModelDropdownOpen(false);
                      }}
                      className="w-full px-3 py-2 rounded-[9px] text-left flex items-center justify-between hover:bg-[#F7F8FA] text-[#4A4F59] cursor-pointer"
                    >
                      <span>默认模型（跟随引擎设置）</span>
                      <span className="font-mono text-[11px] text-[#7C828D]">default</span>
                    </button>
                    {availableModels.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setModel(m.id);
                          setModelDropdownOpen(false);
                        }}
                        className={`w-full px-3 py-2 rounded-[9px] text-left flex items-center justify-between hover:bg-[#F7F8FA] cursor-pointer ${
                          model === m.id ? "bg-[#F1F3F6] font-semibold text-[#1E2024]" : "text-[#1E2024]"
                        }`}
                      >
                        <span className="font-mono truncate">{m.id}</span>
                        {m.isDefault && (
                          <span className="font-mono text-[10px] text-[#7C828D] ml-2 shrink-0">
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
              <label className="block text-[#7C828D] mb-1.5 font-medium">
                默认工作目录（可在具体项目频道中覆盖）
              </label>
              <input
                type="text"
                value={workdir}
                onChange={(e) => setWorkdir(e.target.value)}
                placeholder="留空默认使用专属目录 ~/.raftlite/agents/<handle>，或填写本地项目路径"
                className="w-full px-3.5 py-2.5 rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] focus:bg-[#FFFFFF] focus:border-[#4A4F59] font-mono text-[#1E2024] outline-none transition"
              />
            </div>

            {/* Row 4: ROLE.md */}
            <div>
              <label className="block text-[#7C828D] mb-1.5 font-medium">
                人设与职责边界 (写入{" "}
                <span className="font-mono text-[#4A4F59]">
                  ~/.raftlite/agents/{previewHandle}/ROLE.md
                </span>
                )
              </label>
              <textarea
                rows={8}
                value={rolePrompt}
                onChange={(e) => setRolePrompt(e.target.value)}
                placeholder="描述该 Agent 的职责边界、协作约定与交付要求…"
                className="w-full p-3.5 rounded-[14px] bg-[#F7F8FA] border border-[#ECEEF2] focus:bg-[#FFFFFF] focus:border-[#4A4F59] font-mono text-[12px] text-[#1E2024] leading-relaxed outline-none transition resize-y"
              />
            </div>

            {/* Row 5: Read-only MEMORY.md Preview */}
            <div>
              <div className="flex items-center justify-between text-[#7C828D] mb-1.5 font-medium">
                <span>持久记忆文件 (MEMORY.md · 由 Agent 在协作中自主沉淀)</span>
                {editingAgent && (
                  <div className="flex items-center gap-2 font-mono font-normal text-[11px]">
                    <span>{formatByteSize(editingAgent.memoryPreview)}</span>
                    <button
                      type="button"
                      onClick={handleRefreshMemory}
                      className="px-2 py-0.5 rounded-full bg-[#F7F8FA] border border-[#ECEEF2] hover:text-[#1E2024] cursor-pointer"
                    >
                      {refreshingMem ? "刷新中…" : "刷新"}
                    </button>
                  </div>
                )}
              </div>
              <div className="p-3.5 rounded-[14px] bg-[#F7F8FA] border border-[#ECEEF2] font-mono text-[11.5px] text-[#4A4F59] leading-relaxed whitespace-pre-wrap max-h-52 overflow-y-auto">
                {editingAgent
                  ? editingAgent.memoryPreview?.trim() || "暂无持久记忆内容。"
                  : `创建后将在 ~/.raftlite/agents/${previewHandle}/MEMORY.md 自动初始化持久记忆索引文件。`}
              </div>
            </div>
          </div>
        </form>
      </div>
    </main>
  );
}
