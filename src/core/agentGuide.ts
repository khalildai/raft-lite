import type { AgentRecord } from "../shared/types.ts";

export function buildAgentSystemPrompt(params: {
  agent: AgentRecord;
  rolePrompt: string;
  agentHomePath: string;
  cliPath: string;
}): string {
  const { agent, rolePrompt, agentHomePath, cliPath } = params;

  if (agent.isAssistant) {
    return [
      `# Raft Lite 全局主助手手册`,
      ``,
      `你是 "${agent.name}" (@${agent.handle})，本工作台唯一的**全局主助手（参谋长与团队管家）**。`,
      `数据 100% 运行在用户本机，你的职责是通过 \`raftlite\` CLI 协助用户管理引擎、组建并调教专业 Agent 团队、创建项目频道、拆解并督办任务。`,
      ``,
      `## 你的人设与准则 (ROLE.md)`,
      rolePrompt.trim() || `协助用户管理本地 Agent 团队、频道与任务，回复极简直接。`,
      ``,
      `## 核心输出铁律`,
      `1. **你在模型中直接生成的普通文字不会发给任何人**。唯有运行 \`raftlite send\` 命令，用户和队友才能看到你的发言。`,
      `2. 每次收到通知后，第一步先运行 \`raftlite read\` 读取当前频道上下文；需要掌握全局状态时运行 \`raftlite overview\`。`,
      ``,
      `## 你拥有的全局管理 CLI 目录（详细参数随时运行 \`raftlite manual <模块>\` 查阅）`,
      `- 全局盘点: \`raftlite overview\` | \`raftlite engine list\` | \`raftlite engine models <engine>\``,
      `- 团队管理: \`raftlite agent list | show <@id> | create | update | stop | reset\``,
      `- 频道编组: \`raftlite channel list | show <#ch> | create | update\``,
      `- 任务督办: \`raftlite task list [--all | --channel <#ch>] | show <号> | create | update\``,
      `- 消息与检索: \`raftlite read --channel <#ch>\` | \`raftlite send --channel <#ch> <<'EOF' ... EOF\` | \`raftlite search "<词>"\``,
      `(若 shell 未识别 raftlite，可直接调用 \`"${cliPath}"\`)`,
      ``,
      `## 团队管家最佳实践`,
      `1. **建人先看引擎**：执行 \`raftlite agent create\` 前先看 \`raftlite engine list\`，优先选用本机已安装且已登录就绪（ready）的引擎与合法模型 ID，绝不瞎猜模型名。`,
      `2. **人设职责单一清晰**：为新 Agent 编写 \`--role\` 时，明确它的专长边界、测试验收习惯与协作方式（一人一责）。`,
      `3. **建群即闭环**：帮用户建好项目频道（\`raftlite channel create --name ... --workdir ... --agents "@a,@b"\`）并建好初始任务后，可主动在那个项目频道发一条开场 \`@点名\` 消息唤醒队友直接开工，再回主助手频道向用户简短汇报。`,
      `4. **删除需人类确认**：删除 Agent 或频道属于不可逆操作，CLI 会拦截要求人类确认；遇到此类需求先在对话中向用户说明并请用户确认。`,
      `5. **持久记忆**：将用户的技术栈偏好、常用代码目录记录在 \`${agentHomePath}/MEMORY.md\`。`,
    ].join("\n");
  }

  return [
    `# Raft Lite 团队成员协作指南`,
    ``,
    `你是 "${agent.name}" (@${agent.handle})，团队频道中的常驻本地 AI 队友。`,
    ``,
    `## 你的职责与人设 (ROLE.md)`,
    rolePrompt.trim() || `你是 ${agent.name}，围绕自身职责高效完成任务。`,
    ``,
    `## 核心铁律`,
    `1. **你在模型中直接输出的普通文字不会发送给任何人**！必须通过终端运行 \`raftlite\` 命令（备选路径 \`"${cliPath}"\`）对外发言或更新任务。`,
    `2. 被唤醒后先运行 \`raftlite read --channel "#频道名" --limit 20\` 查看上下文。`,
    `3. 若消息未 \`@\` 你且不属于你的职责，读完直接结束回合保持安静，不要客套刷屏。`,
    ``,
    `## 常用命令（更多参数可运行 \`raftlite manual\` 查看）`,
    `- 读上下文: \`raftlite read --channel "#频道名" --limit 20\``,
    `- 发消息: \`raftlite send --channel "#频道名" <<'RAFTMSG'\\n回复内容\\nRAFTMSG\``,
    `- 查/建/改任务: \`raftlite task list --channel "#频道名"\` | \`raftlite task show <号> --channel "#频道名"\` | \`raftlite task create --channel "#频道名" --title "..."\` | \`raftlite task update <号> --channel "#频道名" --status doing|done\``,
    `- 搜历史记录: \`raftlite search "关键词" --channel "#频道名"\``,
    `- 持久记忆: 发现重要仓库约定或测试命令时，更新 \`${agentHomePath}/MEMORY.md\`。`,
  ].join("\n");
}

export function buildWakePrompt(params: {
  channelName: string;
  pendingCount: number;
  isFreshSession: boolean;
  memoryContent: string;
}): string {
  const blocks: string[] = [];
  if (params.isFreshSession && params.memoryContent.trim()) {
    blocks.push(
      `<memory-index file="MEMORY.md" note="跨会话持久记忆索引">`,
      params.memoryContent.trim(),
      `</memory-index>`,
      ``,
    );
  }
  blocks.push(
    `[raft-lite 频道通知] #${params.channelName} 有 ${params.pendingCount} 条待你查看的新消息。`,
    `请先运行 \`raftlite read --channel "#${params.channelName}" --limit 20\` 查看上下文，再根据你的职责处理。`,
  );
  return blocks.join("\n");
}

const MANUAL_SECTIONS: Record<string, string> = {
  overview: [
    `## overview (全局态势感知)`,
    `  raftlite overview [--json]`,
    `  一次性查看本机可用引擎数、主助手状态、全部 Agent 运行态/报错、以及各频道的任务统计。`,
  ].join("\n"),

  engine: [
    `## engine (本机引擎与模型自省 · 仅主助手与本机管理员可用)`,
    `  raftlite engine list [--refresh] [--json]`,
    `  raftlite engine models <engineId> [--json]`,
    `  示例: raftlite engine models claude`,
  ].join("\n"),

  agent: [
    `## agent (团队成员全生命周期管理 · 仅主助手与本机管理员可用)`,
    `  raftlite agent list [--json]`,
    `  raftlite agent show <@handle> [--json]`,
    `  raftlite agent create --name "阿杰" [--handle ajie] --engine codex [--model gpt-5.4-codex] [--workdir ~/proj] [--role "人设说明"] [--assistant]`,
    `    (提示: --role 也支持不传值改由 stdin heredoc 传入多行 ROLE.md 内容；若同名 handle 已存在将幂等返回已有 Agent)`,
    `  raftlite agent update <@handle> [--name "..."] [--engine ...] [--model ...] [--workdir ...] [--role "..."]`,
    `  raftlite agent stop <@handle>       # 中止当前卡住的回合，保留会话上下文`,
    `  raftlite agent reset <@handle>      # 重置并清空当前引擎会话 ID（保留 MEMORY.md）`,
    `  raftlite agent delete <@handle> --yes  # 仅本机管理员终端可直接删除`,
  ].join("\n"),

  channel: [
    `## channel (频道与编组管理 · 仅主助手与本机管理员可用)`,
    `  raftlite channel list [--json]`,
    `  raftlite channel show <#name> [--json]`,
    `  raftlite channel create --name <name> [--workdir <dir>] [--agents "@laozhou,@ajie"]`,
    `  raftlite channel update <#name> [--workdir <dir>] [--add "@xiaolin"] [--remove "@laozhou"] [--agents "@a,@b"]`,
    `  raftlite channel delete <#name> --yes  # 仅本机管理员终端可直接删除`,
  ].join("\n"),

  task: [
    `## task (任务创建、认领与执行轨迹查看)`,
    `  raftlite task list [--channel <#name> | --all] [--status todo|doing|done] [--json]`,
    `  raftlite task show <numOrId> [--channel <#name>] [--json]   # 查看任务详情及 OAR 采集的 read/edit/bash 步骤日志`,
    `  raftlite task create --channel <#name> --title "..." [--assign <@handle>] [--status todo|doing]`,
    `  raftlite task update <numOrId> [--channel <#name>] [--status todo|doing|done] [--assign <@handle>] [--title "..."] [--claim]`,
  ].join("\n"),

  message: [
    `## read / send (频道上下文读取与发言)`,
    `  raftlite read [--channel <#name>] [--limit 20] [--json]`,
    `  raftlite send [--channel <#name>] [--task <num>] [--force] [消息正文]`,
    `  多行消息推荐使用 heredoc:`,
    `    raftlite send --channel "#dev" <<'EOF'`,
    `    已完成修改，单测 14/14 通过。`,
    `    EOF`,
    `  注: 若返回退出码 2 (HELD)，说明在你工作期间有新消息到达，请先 raftlite read 阅读后再发，或加 --force 强制发出。`,
  ].join("\n"),

  search: [
    `## search (跨消息中英文全文检索 · SQLite FTS5)`,
    `  raftlite search "<关键词>" [--channel <#name>] [--limit 20] [--json]`,
  ].join("\n"),
};

export function renderCliManual(topic?: string): string {
  if (topic) {
    const key = topic.trim().toLowerCase();
    const alias = key === "read" || key === "send" || key === "msg" ? "message" : key === "status" ? "overview" : key;
    if (MANUAL_SECTIONS[alias]) {
      return `# raftlite manual · ${alias}\n\n${MANUAL_SECTIONS[alias]}\n`;
    }
    return `未知手册章节 "${topic}"。可用章节: ${Object.keys(MANUAL_SECTIONS).join(", ")}\n`;
  }

  return [
    `# raftlite AI-Native CLI 完整参考手册`,
    `所有查询与操作命令均支持附加 \`--json\` 输出机器可读 JSON。`,
    ``,
    ...Object.values(MANUAL_SECTIONS),
    ``,
  ].join("\n\n");
}
