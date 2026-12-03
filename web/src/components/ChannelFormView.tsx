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
    <main className="flex-1 flex flex-col min-w-0 bg-[#FFFFFF]">
      <header className="h-[48px] shrink-0 px-6 border-b border-[#E5E5E7] flex items-center justify-between">
        <span className="font-medium text-sm text-[#141416]">
          {mode === "create" ? "新建频道" : `频道设置 · #${channel?.name ?? ""}`}
        </span>

        {mode === "edit" && onDelete && (
          <div className="flex items-center gap-2 text-xs">
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="px-2.5 py-1 rounded-md border border-[#E5E5E7] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
              >
                删除频道
              </button>
            ) : (
              <>
                <span className="text-[#787880]">确认删除该频道及全部记录？</span>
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
              </>
            )}
          </div>
        )}
      </header>

      <form
        onSubmit={handleSubmit}
        className="flex-1 overflow-y-auto px-8 py-8 max-w-xl space-y-6 text-xs"
      >
        {errorMessage && (
          <div className="px-3 py-2 rounded-md border border-[#E5E5E7] bg-[#FAFAFA] text-[#B91C1C]">
            {errorMessage}
          </div>
        )}

        {/* Channel Name */}
        <div>
          <label className="block text-[#787880] mb-1.5">频道名称</label>
          <div className="flex items-center px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] focus-within:border-[#141416] transition">
            <span className="font-mono text-[#787880] mr-1.5">#</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="search-v2"
              autoFocus={mode === "create"}
              className="flex-1 bg-transparent outline-none font-medium text-[#141416]"
            />
          </div>
        </div>

        {/* Channel Workdir */}
        <div>
          <label className="block text-[#787880] mb-1.5">
            关联本地项目目录（频道内 Agent 将在此目录下执行任务，留空则使用 Agent 默认目录）
          </label>
          <input
            type="text"
            value={workdir}
            onChange={(e) => setWorkdir(e.target.value)}
            placeholder="~/Workspace/my-project"
            className="w-full px-3 py-2 rounded-md bg-[#FAFAFA] border border-[#E5E5E7] focus:border-[#141416] font-mono text-[#141416] outline-none transition"
          />
        </div>

        {/* Member Agents Multi-select */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <label className="text-[#787880]">
              勾选加入本频道的 Agents（已选 {selectedIds.length}/{agents.length}）
            </label>
            {agents.length > 0 && (
              <div className="flex items-center gap-2 text-[11px] text-[#787880]">
                <button
                  type="button"
                  onClick={() => setSelectedIds(agents.map((a) => a.id))}
                  className="hover:text-[#141416] cursor-pointer"
                >
                  全选
                </button>
                <span>·</span>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="hover:text-[#141416] cursor-pointer"
                >
                  清空
                </button>
              </div>
            )}
          </div>

          {agents.length === 0 ? (
            <div className="p-4 rounded-lg border border-[#E5E5E7] bg-[#FAFAFA] flex items-center justify-between">
              <span className="text-[#787880]">当前尚未创建任何 Agent</span>
              <button
                type="button"
                onClick={onGoCreateAgent}
                className="px-2.5 py-1 rounded border border-[#E5E5E7] bg-[#FFFFFF] text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
              >
                去创建 Agent
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#E5E5E7] border border-[#E5E5E7] rounded-lg bg-[#FFFFFF]">
              {agents.map((ag) => {
                const checked = selectedIds.includes(ag.id);
                return (
                  <label
                    key={ag.id}
                    className="px-3.5 py-3 flex items-center justify-between gap-4 cursor-pointer hover:bg-[#FAFAFA] transition"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[13px] text-[#141416]">
                        {ag.name}{" "}
                        <span className="font-mono text-[11px] text-[#787880] font-normal ml-1">
                          @{ag.handle} · {ag.engine}
                        </span>
                      </div>
                      <div className="text-[#787880] mt-0.5 truncate">{summarizeRole(ag)}</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAgent(ag.id)}
                      className="accent-[#141416] w-4 h-4 shrink-0 cursor-pointer"
                    />
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="pt-2 flex items-center gap-2.5">
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-md bg-[#141416] text-[#FFFFFF] hover:bg-[#27272A] disabled:opacity-50 font-medium transition cursor-pointer"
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
            className="px-3 py-2 rounded-md border border-[#E5E5E7] text-[#52525B] hover:text-[#141416] hover:bg-[#F4F4F5] transition cursor-pointer"
          >
            取消
          </button>
        </div>
      </form>
    </main>
  );
}
