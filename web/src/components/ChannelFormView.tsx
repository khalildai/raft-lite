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

export function ChannelFormView({
  mode,
  channel,
  agents,
  onSave,
  onCancel,
  onDelete,
  onGoCreateAgent,
}: ChannelFormViewProps) {
  const workerAgents = agents.filter((a) => !a.isAssistant);
  const selectableAgents = workerAgents.length > 0 ? workerAgents : agents;

  const [name, setName] = useState(channel?.name ?? "");
  const [workdir, setWorkdir] = useState(
    channel?.workdir ?? (mode === "create" ? selectableAgents[0]?.workdir ?? "" : ""),
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(
    channel ? channel.agentIds : selectableAgents.map((a) => a.id),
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
      setWorkdir(selectableAgents[0]?.workdir ?? "");
      setSelectedIds(selectableAgents.map((a) => a.id));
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
      setErrorMessage(err instanceof Error ? err.message : "保存失败");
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
      setErrorMessage(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <main className="flex-1 minimal-surface flex flex-col min-w-0 min-h-0 overflow-hidden">
      <header className="h-[48px] shrink-0 px-6 border-b border-[#ECEDF0] flex items-center justify-between">
        <span className="font-semibold text-[14.5px] text-[#18191B]">
          {mode === "create" ? "新建频道" : `#${channel?.name ?? ""}`}
        </span>

        {mode === "edit" && onDelete && (
          <div className="flex items-center gap-2 text-xs">
            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="text-[#8A8F98] hover:text-[#B91C1C] transition cursor-pointer"
              >
                删除频道
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={deleting}
                  className="px-2.5 py-1 rounded-lg bg-[#18191B] text-[#FFFFFF] font-medium cursor-pointer"
                >
                  {deleting ? "删除中…" : "确认删除"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-2 py-1 text-[#8A8F98] hover:text-[#18191B] cursor-pointer"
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
        className="flex-1 min-h-0 overflow-y-auto px-7 py-6 max-w-lg space-y-5 text-xs"
      >
        {errorMessage && (
          <div className="px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] text-[#B91C1C]">
            {errorMessage}
          </div>
        )}

        <div>
          <label className="block text-[#8A8F98] mb-1.5">名称</label>
          <div className="flex items-center px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] focus-within:bg-[#FFFFFF] focus-within:border-[#18191B] transition">
            <span className="text-[#8A8F98] mr-1">#</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="project-name"
              autoFocus={mode === "create"}
              className="flex-1 bg-transparent outline-none text-[13px] text-[#18191B]"
            />
          </div>
        </div>

        <div>
          <label className="block text-[#8A8F98] mb-1.5">项目目录</label>
          <input
            type="text"
            value={workdir}
            onChange={(e) => setWorkdir(e.target.value)}
            placeholder="可选，例如 ~/code/my-app"
            className="w-full px-3 py-2 rounded-lg bg-[#F7F8FA] border border-[#ECEDF0] focus:bg-[#FFFFFF] focus:border-[#18191B] font-mono text-[#18191B] outline-none transition"
          />
        </div>

        <div>
          <label className="block text-[#8A8F98] mb-1.5">成员</label>
          {selectableAgents.length === 0 ? (
            <div className="p-3.5 rounded-xl border border-[#ECEDF0] bg-[#F7F8FA] flex items-center justify-between">
              <span className="text-[#8A8F98]">暂无可选成员</span>
              <button
                type="button"
                onClick={onGoCreateAgent}
                className="text-[#18191B] font-medium hover:underline cursor-pointer"
              >
                去创建
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#ECEDF0] border border-[#ECEDF0] rounded-xl bg-[#FFFFFF] overflow-hidden">
              {selectableAgents.map((ag) => {
                const checked = selectedIds.includes(ag.id);
                return (
                  <label
                    key={ag.id}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-[#F7F8FA] transition"
                  >
                    <span className="text-[13px] text-[#18191B] truncate">
                      {ag.name}{" "}
                      <span className="font-mono text-[11px] text-[#8A8F98] ml-1">
                        @{ag.handle}
                      </span>
                    </span>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAgent(ag.id)}
                      className="accent-[#18191B] w-4 h-4 shrink-0 cursor-pointer"
                    />
                  </label>
                );
              })}
            </div>
          )}
        </div>

        <div className="pt-2 flex items-center gap-2">
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-[#18191B] text-[#FFFFFF] hover:opacity-90 disabled:opacity-40 font-medium transition cursor-pointer"
          >
            {saving ? "保存中…" : mode === "create" ? "创建" : "保存"}
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 rounded-lg text-[#52565E] hover:text-[#18191B] hover:bg-[#EFF1F5] transition cursor-pointer"
          >
            取消
          </button>
        </div>
      </form>
    </main>
  );
}
