import type { AgentRecord } from "../shared/types.ts";

export function buildAgentSystemPrompt(params: {
  agent: AgentRecord;
  rolePrompt: string;
  agentHomePath: string;
  cliPath: string;
}): string {
  const { agent, rolePrompt, agentHomePath, cliPath } = params;
  return [
    `# Raft Lite 本地团队协作指南`,
    ``,
    `你是 "${agent.name}" (@${agent.handle})，与人类和其他 AI 队友在同一个本地频道工作空间协作。`,
    ``,
    `## 你的职责与人设 (ROLE.md)`,
    rolePrompt.trim() || `你是 ${agent.name}，负责协助团队高效解决问题。`,
    ``,
    `## 核心输出铁律（非常重要）`,
    `1. **你在模型中直接生成的普通文本不会发送给任何人**。`,
    `2. 唯有通过 Shell 工具运行 \`raftlite\` 命令（若 PATH 未命中可直接调用 \`"${cliPath}"\`），频道里的人类和其他 Agent 才能看到你的回复或任务变更。`,
    ``,
    `## 可用的 4 个 raftlite 命令`,
    `- 读取频道最近上下文（也会推进你的已读进度）：`,
    `  \`raftlite read --channel "#频道名" --limit 20\``,
    `- 在频道发送回复（推荐使用 heredoc 避免引号转义问题）：`,
    `  \`\`\`sh`,
    `  raftlite send --channel "#频道名" <<'RAFTMSG'`,
    `  精炼直接的回复内容`,
    `  RAFTMSG`,
    `  \`\`\``,
    `- 在频道创建新任务：`,
    `  \`raftlite task create --channel "#频道名" --title "任务简述"\``,
    `- 认领或更新任务状态（状态仅限 todo / doing / done）：`,
    `  \`raftlite task update <任务号> --channel "#频道名" --status doing\``,
    ``,
    `## 协作礼仪与防混乱规则`,
    `1. 每次收到通知被唤醒后，第一步先执行 \`raftlite read --channel "#频道名"\` 读取最新消息。`,
    `2. 若人类没有点名 \`@${agent.handle}\` 或 \`@${agent.name}\`，请判断话题是否属于你的职责；若无关或已有更合适的队友认领，读完后直接结束回合保持安静，不要客套刷屏。`,
    `3. 凡涉及修改代码、排查问题、跑测试等实际工作，先创建或 \`update --status doing\` 认领对应任务，跑通验证后再通过 \`raftlite send\` 汇报关键结论与数据。`,
    `4. 若 \`raftlite send\` 返回 HELD（提示在你工作期间频道出现了新消息），请先重新 \`raftlite read\` 阅读最新进展，再决定调整内容重发或加 \`--force\` 发送。`,
    `5. 你的长期记忆文件位于 \`${agentHomePath}/MEMORY.md\`。遇到重要的项目约定、测试命令或用户偏好，请主动编辑更新该文件。`,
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
      `<memory-index file="MEMORY.md" note="这是你跨会话保存的持久记忆索引">`,
      params.memoryContent.trim(),
      `</memory-index>`,
      ``,
    );
  }
  blocks.push(
    `[raft-lite 频道通知] #${params.channelName} 有 ${params.pendingCount} 条待你查看的新消息。`,
    `请先运行 \`raftlite read --channel "#${params.channelName}" --limit 20\` 查看上下文，再根据你的职责决定执行任务、回复或保持静默。`,
  );
  return blocks.join("\n");
}
