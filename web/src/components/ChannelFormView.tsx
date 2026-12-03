import { useEffect, useState } from "react";
import type { AgentRecord, ChannelRecord } from "../../../src/shared/types.ts";

interface ChannelFormViewProps {
  mode: "create" | "edit";
  channel?: ChannelRecord | null;
  agents: AgentRecord[];
  onSave: (payload: {
    name: string;
    workdir: string | null;
    agentIds: string[];
  }) => Promise<void>;
  onCancel: () => void;
  onDelete?: () => Promise<void>;
  onGoCreateAgent: () => void;
}

function summarizeRole(agent: AgentRecord): string {
  if (agent.rolePrompt) {
    const lines = agent.rolePrompt
      .split("\n")
      .map((l) => l.replace(/^[-*#\s]+/, "").trim())
      .filter((l) => l && !l.startsWith("你是"));
    if (lines[0]) return lines[0];
  }
  return `默认目录 ${agent.workdir}`;
}

export function ChannelFormView({
  mode,
  channel,
  agents,
  onSave,
  onCancel,
  onDelete,
  onGoCreateAgent,
}: ChannelFormViewProps) {
  const [name, setName] = useState(channel?.name ?? "");
  const [workdir, setWorkdir] = useState(
    channel?.workdir ?? (mode === "create" ? agents[0]?.workdir ?? "" : ""),
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(
    channel ? channel.agentIds : agents.map((a) => a.id),
  );
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setConfirmDelete(false);
    setErrorMessage(null);
    if (mode === "edit" && channel) {
      setName(channel.name);
      setWorkdir(channel.workdir ?? "");
      setSelectedIds(channel.agentIds);
    } else if (mode === "create") {
      setName("");
      setWorkdir(agents[0]?.workdir ?? "");
      setSelectedIds(agents.map((a) => a.id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, channel?.id]);

  const toggleAgent = (agentId: string) => {
    setSelectedIds((prev) =>
      prev.includes(agentId) ? prev.filter((id) => id !== agentId) : [...prev, agentId],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const cleanedName = name.trim().replace(/^#+/, "");
    if (!cleanedName) {
      setErrorMessage("请输入频道名称");
      return;
    }

    setSaving(true);
    try {
      await onSave({
        name: cleanedName,
        workdir: workdir.trim() ? workdir.trim() : null,
        agentIds: selectedIds,
      });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "保存频道失败");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!onDelete || deleting) return;
    setErrorMessage(null);
    setDeleting(true);
    try {
      await onDelete();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "删除频道失败");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <main className="flex-1 nordic-island flex flex-col min-w-0 min-h-0 overflow-hidden">
      <header className="px-6 py-3.5 border-b border-[#ECEEF2] flex items-center justify-between gap-3 shrink-0">
        <span className="font-semibold text-[15.5px] tracking-tight text-[#1E2024]">
          {mode === "create" ? "新建项目频道" : `频道设置 · #${channel?.name ?? ""}`}
        </span>

        {mode === "edit" && onDelete && (
          <div className="flex items-center gap-2 text-xs">
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="px-3 py-1.5 rounded-full bg-[#F1F3F6] hover:bg-[#E9ECF1] text-[#4A4F59] hover:text-[#1E2024] transition cursor-pointer"
              >
                删除频道
              </button>
            ) : (
              <>
                <span className="text-[#7C828D]">确认删除该频道及全部记录？</span>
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
              </>
            )}
          </div>
        )}
      </header>

      <form
        onSubmit={handleSubmit}
        className="flex-1 min-h-0 overflow-y-auto px-7 py-6 max-w-2xl space-y-6 text-xs"
      >
        {errorMessage && (
          <div className="px-3.5 py-2.5 rounded-[12px] border border-[#DDE1E8] bg-[#F7F8FA] text-[#B91C1C]">
            {errorMessage}
          </div>
        )}

        <div>
          <label className="block text-[#7C828D] mb-1.5 font-medium">频道名称</label>
          <div className="flex items-center px-3.5 py-2.5 rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] focus-within:bg-[#FFFFFF] focus-within:border-[#4A4F59] transition">
            <span className="font-mono text-[#7C828D] mr-1.5">#</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="search-v2"
              autoFocus={mode === "create"}
              className="flex-1 bg-transparent outline-none font-medium text-[#1E2024]"
            />
          </div>
        </div>

        <div>
          <label className="block text-[#7C828D] mb-1.5 font-medium">
            关联本地项目目录（频道内 Agent 将在此目录下执行任务，留空则沿用各自默认目录）
          </label>
          <input
            type="text"
            value={workdir}
            onChange={(e) => setWorkdir(e.target.value)}
            placeholder="~/Workspace/my-project"
            className="w-full px-3.5 py-2.5 rounded-[12px] bg-[#F7F8FA] border border-[#ECEEF2] focus:bg-[#FFFFFF] focus:border-[#4A4F59] font-mono text-[#1E2024] outline-none transition"
          />
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-[#7C828D] font-medium">
              勾选加入本频道的团队成员（已选 {selectedIds.length}/{agents.length}）
            </label>
            {agents.length > 0 && (
              <div className="flex items-center gap-2 text-[11px] text-[#7C828D]">
                <button
                  type="button"
                  onClick={() => setSelectedIds(agents.map((a) => a.id))}
                  className="hover:text-[#1E2024] cursor-pointer"
                >
                  全选
                </button>
                <span>·</span>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="hover:text-[#1E2024] cursor-pointer"
                >
                  清空
                </button>
              </div>
            )}
          </div>

          {agents.length === 0 ? (
            <div className="p-4 rounded-[14px] border border-[#ECEEF2] bg-[#F7F8FA] flex items-center justify-between">
              <span className="text-[#7C828D]">当前尚未创建任何 Agent</span>
              <button
                type="button"
                onClick={onGoCreateAgent}
                className="px-3 py-1.5 rounded-full border border-[#DDE1E8] bg-[#FFFFFF] text-[#1E2024] hover:bg-[#F1F3F6] transition cursor-pointer"
              >
                去创建 Agent
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {agents.map((ag) => {
                const checked = selectedIds.includes(ag.id);
                return (
                  <label
                    key={ag.id}
                    className={`px-4 py-3 rounded-[14px] border flex items-center justify-between gap-4 cursor-pointer transition ${
                      checked
                        ? "bg-[#F7F8FA] border-[#4A4F59]/45"
                        : "bg-[#FFFFFF] border-[#ECEEF2] hover:bg-[#F7F8FA]"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-[13px] text-[#1E2024]">
                        {ag.name}{" "}
                        <span className="font-mono text-[11px] text-[#7C828D] font-normal ml-1">
                          @{ag.handle} · {ag.engine}
                        </span>
                      </div>
                      <div className="text-[#7C828D] mt-0.5 truncate">{summarizeRole(ag)}</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAgent(ag.id)}
                      className="accent-[#1E2024] w-4 h-4 shrink-0 cursor-pointer"
                    />
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <div className="pt-2 flex items-center gap-2.5">
          <button
            type="submit"
            disabled={saving}
            className="px-5 py-2.5 rounded-full bg-[#1E2024] text-[#FFFFFF] hover:opacity-90 disabled:opacity-50 font-medium transition cursor-pointer"
          >
            {saving
              ? "保存中…"
              : mode === "create"
                ? "创建频道并进入对话"
                : "保存频道设置"}
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2.5 rounded-full bg-[#F1F3F6] hover:bg-[#E9ECF1] text-[#4A4F59] hover:text-[#1E2024] font-medium transition cursor-pointer"
          >
            取消
          </button>
        </div>
      </form>
    </main>
  );
}
