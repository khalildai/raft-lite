import type { AgentRecord, ChannelRecord, EngineInfo } from "./types.ts";

export type SlashCommandMode = "guided" | "instant" | "control";
export type CommandSlotType = "select" | "select-custom" | "multi";
export type SlotValue = string | string[];
export type SlotValuesMap = Record<string, SlotValue>;

export interface CommandSlotSpec {
  key: string;
  label: string;
  type: CommandSlotType;
  mono?: boolean;
  defaultValue: SlotValue;
  options: string[];
  customPlaceholder?: string;
}

export interface AssistantCommandSpec {
  cmd: string;
  group: string;
  title: string;
  desc: string;
  aliases: string[];
  mode: SlashCommandMode;
  modeLabel: string;
  assistantOnly?: boolean;
  placeholder?: string;
  instantPrompt?: string;
  cliHint?: string;
  slots: CommandSlotSpec[];
}

export interface CommandWorkspaceContext {
  isAssistantRoom: boolean;
  channels: ChannelRecord[];
  agents: AgentRecord[];
  engines: EngineInfo[];
  currentChannel?: ChannelRecord | null;
}

export interface PresetQuickChip {
  cmd: string;
  label: string;
  showPlus?: boolean;
}

export interface StarterBlueprint {
  cmd: string;
  label: string;
  desc: string;
}

export interface ParsedHumanMessage {
  kind: "regular" | "command" | "note";
  cmdTag: string | null;
  body: string;
}

export interface AssistantReceiptAction {
  key: string;
  label: string;
  kind: "jump-channel" | "guide-command" | "instant-command" | "open-agents";
  channelId?: string;
  cmd?: string;
  presetSlots?: Partial<SlotValuesMap>;
}

export const ASSISTANT_PRESET_CHIPS: PresetQuickChip[] = [
  { cmd: "/team", label: "搭团队频道", showPlus: true },
  { cmd: "/agent", label: "招新成员", showPlus: true },
  { cmd: "/task", label: "拆解派单", showPlus: true },
  { cmd: "/overview", label: "全局盘点" },
  { cmd: "/engines", label: "引擎诊断" },
];

export const ASSISTANT_STARTER_BLUEPRINTS: StarterBlueprint[] = [
  {
    cmd: "/team",
    label: "一键搭建项目团队频道",
    desc: "检测本机可用引擎，配齐架构、研发与测试队友并绑定代码目录",
  },
  {
    cmd: "/agent",
    label: "招募专业 Agent 成员",
    desc: "按专长生成 ROLE.md 职责边界与持久记忆目录",
  },
  {
    cmd: "/overview",
    label: "盘点本机已就绪的引擎与模型",
    desc: "立即扫描 Claude Code、Codex、Kimi 等本地 CLI 与认证状态",
  },
];

const GROUP_BUILD = "搭建与编组 · Build";
const GROUP_MANAGE = "调度与洞察 · Manage";
const GROUP_CONTROL = "记忆与会话控制 · Control";

function uniqueStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function deriveReadyEngines(engines: EngineInfo[]): string[] {
  const ready = uniqueStrings(
    engines.filter((e) => e.available && e.authenticated).map((e) => e.id),
  );
  if (ready.length > 0) return ready;

  const installed = uniqueStrings(engines.filter((e) => e.available).map((e) => e.id));
  if (installed.length > 0) return installed;

  return ["claude", "codex", "kimi"];
}

function deriveRealWorkdirs(
  projectChannels: ChannelRecord[],
  workerAgents: AgentRecord[],
): string[] {
  const rawDirs: string[] = [];
  for (const ch of projectChannels) {
    if (ch.workdir && ch.workdir.trim() && ch.workdir.trim() !== "~") {
      rawDirs.push(ch.workdir.trim());
    }
  }
  for (const ag of workerAgents) {
    if (ag.workdir && ag.workdir.trim() && ag.workdir.trim() !== "~") {
      rawDirs.push(ag.workdir.trim());
    }
  }
  return uniqueStrings(rawDirs);
}

export function buildAvailableCommands(ctx: CommandWorkspaceContext): AssistantCommandSpec[] {
  if (!ctx.isAssistantRoom) {
    return [
      {
        cmd: "/task",
        group: GROUP_MANAGE,
        title: "新建频道任务",
        desc: "打开新建任务面板并指派本频道成员",
        aliases: ["任务", "新建任务", "task", "todo"],
        mode: "control",
        modeLabel: "打开面板",
        slots: [],
      },
      {
        cmd: "/note",
        group: GROUP_CONTROL,
        title: "记录静默备注",
        desc: "仅保存在当前频道作为备忘记录，不唤醒成员执行",
        aliases: ["备注", "记事", "note"],
        mode: "guided",
        modeLabel: "引导填入",
        placeholder: "输入静默备注内容（发送后不触发成员响应）…",
        cliHint: "静默备注 · 仅写入频道时间线，不触发 Agent 唤醒",
        slots: [],
      },
      {
        cmd: "/stop",
        group: GROUP_CONTROL,
        title: "中止当前执行",
        desc: "立即停止本频道正在运行的成员回合（保留会话上下文）",
        aliases: ["停止", "中止", "stop", "abort"],
        mode: "control",
        modeLabel: "即刻生效",
        slots: [],
      },
      {
        cmd: "/clear",
        group: GROUP_CONTROL,
        title: "重置会话上下文",
        desc: "清空本频道成员当前会话 ID（保留 MEMORY.md 长期记忆，需确认）",
        aliases: ["重置", "清空", "clear", "reset"],
        mode: "control",
        modeLabel: "即刻生效",
        slots: [],
      },
    ];
  }

  const projectChannels = ctx.channels.filter((c) => !c.isDirect && c.name !== "assistant");
  const workerAgents = ctx.agents.filter((a) => !a.isAssistant);
  const readyEngines = deriveReadyEngines(ctx.engines);
  const realWorkdirs = deriveRealWorkdirs(projectChannels, workerAgents);
  const knownWorkdirs = realWorkdirs.length > 0 ? realWorkdirs : ["~/workspace/app"];

  const agentSlots: CommandSlotSpec[] = [
    {
      key: "action",
      label: "动作",
      type: "select",
      defaultValue: "新建成员",
      options:
        workerAgents.length > 0
          ? ["新建成员", "调整已有成员 ROLE.md", "切换引擎 / 模型"]
          : ["新建成员"],
    },
    {
      key: "persona",
      label: "角色模板",
      type: "select",
      defaultValue: "核心研发工程师",
      options: ["核心研发工程师", "系统架构师", "测试与回归专家", "安全审计专员", "自定义人设"],
    },
    {
      key: "engine",
      label: "引擎",
      type: "select",
      mono: true,
      defaultValue: "自动优选",
      options: ["自动优选", ...readyEngines],
    },
  ];

  if (workerAgents.length > 0) {
    agentSlots.push({
      key: "target",
      label: "目标成员",
      type: "select",
      defaultValue: "不限 (新建时忽略)",
      options: [
        "不限 (新建时忽略)",
        ...workerAgents.map((a) => `${a.name} (@${a.handle})`),
      ],
    });
  }

  const channelSlots: CommandSlotSpec[] = [
    {
      key: "action",
      label: "动作",
      type: "select",
      defaultValue: "新建频道",
      options:
        projectChannels.length > 0
          ? ["新建频道", "调整已有频道成员", "更改工作目录"]
          : ["新建频道"],
    },
    {
      key: "workdir",
      label: "目录",
      type: "select-custom",
      mono: true,
      defaultValue: realWorkdirs[0] ?? "不绑定目录",
      options: ["不绑定目录", ...knownWorkdirs],
      customPlaceholder: "输入本地路径如 ~/code/my-app",
    },
  ];

  if (workerAgents.length > 0) {
    const memberHandles = workerAgents.map((a) => `@${a.handle}`);
    channelSlots.push({
      key: "members",
      label: "预选成员",
      type: "multi",
      mono: true,
      defaultValue: memberHandles.slice(0, 3),
      options: memberHandles,
    });
  }

  const channelOptions = projectChannels.map((c) => `# ${c.name}`);

  return [
    {
      cmd: "/team",
      group: GROUP_BUILD,
      title: "组建项目团队频道",
      desc: "一键配齐多角色 Agent、绑定目录并创建项目频道",
      aliases: ["团队", "建群", "频道", "team", "setup"],
      mode: "guided",
      modeLabel: "引导填入",
      assistantOnly: true,
      placeholder: "描述项目目标或特殊要求（可选，直接回车即可交由助手搭建）…",
      cliHint: "raftlite engine list → agent create ×N → channel create → task create",
      slots: [
        {
          key: "recipe",
          label: "配方",
          type: "select",
          defaultValue: "全栈三人组 (架构+研发+测试)",
          options: [
            "全栈三人组 (架构+研发+测试)",
            "代码审查双人组 (研发+审查)",
            "专项研究小队 (调研+撰写)",
            "自定义角色编排",
          ],
        },
        {
          key: "workdir",
          label: "目录",
          type: "select-custom",
          mono: true,
          defaultValue: realWorkdirs[0] ?? "由助手询问或自动推断",
          options: ["由助手询问或自动推断", ...knownWorkdirs],
          customPlaceholder: "输入本地路径如 ~/code/my-app",
        },
        {
          key: "engine",
          label: "引擎",
          type: "select",
          mono: true,
          defaultValue: "自动优选",
          options: ["自动优选", ...readyEngines],
        },
      ],
    },
    {
      cmd: "/agent",
      group: GROUP_BUILD,
      title: "创建或调整成员",
      desc: "探测可用引擎，招募新 Agent 或调教 ROLE.md 人设",
      aliases: ["成员", "招募", "人设", "agent", "role"],
      mode: "guided",
      modeLabel: "引导填入",
      assistantOnly: true,
      placeholder: "补充成员名称、职责边界或需调整的问题（如：擅长 Go 并发和压力测试）…",
      cliHint: "raftlite agent create | update --engine --model --workdir --role",
      slots: agentSlots,
    },
    {
      cmd: "/channel",
      group: GROUP_BUILD,
      title: "新建或调整频道",
      desc: "创建协作频道、绑定本地工作目录或增减现有队友",
      aliases: ["频道", "拉群", "工作目录", "channel", "workdir"],
      mode: "guided",
      modeLabel: "引导填入",
      assistantOnly: true,
      placeholder: "输入频道名称（如 #billing-v2）及补充说明…",
      cliHint: "raftlite channel create | update --workdir --agents",
      slots: channelSlots,
    },
    {
      cmd: "/task",
      group: GROUP_MANAGE,
      title: "拆解并派发任务",
      desc: "在目标频道自动建单，并 @点名 对应成员立即开工",
      aliases: ["任务", "派单", "拆解", "task", "todo"],
      mode: "guided",
      modeLabel: "引导填入",
      placeholder: "描述要推进的需求或问题，助手将自动拆解任务并唤醒负责人…",
      cliHint: "raftlite task create --channel --title --assign → send @mention",
      slots: [
        {
          key: "channel",
          label: "频道",
          type: "select",
          mono: true,
          defaultValue: channelOptions[0] ?? "由助手自动匹配",
          options: [...channelOptions, "由助手自动匹配"],
        },
        {
          key: "granularity",
          label: "方式",
          type: "select",
          defaultValue: "自动拆解多条任务",
          options: ["自动拆解多条任务", "创建单条任务并指派"],
        },
        {
          key: "assignee",
          label: "指派",
          type: "select",
          mono: true,
          defaultValue: "按专长自动分配",
          options: ["按专长自动分配", ...workerAgents.map((a) => `@${a.handle}`)],
        },
      ],
    },
    {
      cmd: "/overview",
      group: GROUP_MANAGE,
      title: "全局状态盘点",
      desc: "汇总本机引擎就绪度、Agent 活度与各频道未完任务",
      aliases: ["盘点", "状态", "总览", "overview", "status"],
      mode: "instant",
      modeLabel: "回车直发",
      assistantOnly: true,
      instantPrompt: "盘点一下当前本机所有引擎、Agent 运行态以及各频道的未完成任务概况。",
      cliHint: "raftlite overview --json",
      slots: [],
    },
    {
      cmd: "/engines",
      group: GROUP_MANAGE,
      title: "本机引擎与模型诊断",
      desc: "刷新扫描本机已登录 CLI、鉴权状态与可用模型清单",
      aliases: ["引擎", "模型", "扫描", "engines", "engine", "models"],
      mode: "instant",
      modeLabel: "回车直发",
      assistantOnly: true,
      instantPrompt: "重新扫描本机已安装的 Agent CLI 引擎，列出认证状态与推荐默认模型。",
      cliHint: "raftlite engine list --refresh",
      slots: [],
    },
    {
      cmd: "/search",
      group: GROUP_MANAGE,
      title: "跨频道全文检索",
      desc: "使用内置 SQLite FTS5 搜索历史消息、架构决策与任务记录",
      aliases: ["搜索", "检索", "历史", "search", "find"],
      mode: "guided",
      modeLabel: "引导填入",
      assistantOnly: true,
      placeholder: "输入要检索的关键词（支持中英文，如：RRF 并发重排、接口鉴权）…",
      cliHint: 'raftlite search "<query>" [--channel] --json',
      slots: [
        {
          key: "scope",
          label: "范围",
          type: "select",
          mono: true,
          defaultValue: "全部频道",
          options: ["全部频道", ...channelOptions],
        },
      ],
    },
    {
      cmd: "/memory",
      group: GROUP_CONTROL,
      title: "查看或沉淀持久记忆",
      desc: "读取或更新助手 MEMORY.md，固化技术栈偏好与仓库约定",
      aliases: ["记忆", "偏好", "规范", "memory", "remember"],
      mode: "guided",
      modeLabel: "引导填入",
      assistantOnly: true,
      placeholder: "输入希望助手长期记住的偏好（如：默认测试命令 pnpm test，偏好极简代码）…",
      cliHint: "Read / Update ~/.raftlite/agents/assistant/MEMORY.md",
      slots: [
        {
          key: "action",
          label: "操作",
          type: "select",
          defaultValue: "沉淀新偏好",
          options: ["沉淀新偏好", "查看当前 MEMORY.md", "整理归档记忆"],
        },
      ],
    },
    {
      cmd: "/note",
      group: GROUP_CONTROL,
      title: "记录静默备注",
      desc: "仅保存在对话流作为备忘记录，不唤醒助手执行",
      aliases: ["备注", "记事", "note"],
      mode: "guided",
      modeLabel: "引导填入",
      placeholder: "输入静默备注内容（发送后不触发助手响应）…",
      cliHint: "router.ts: trimmed.startsWith('/note') → 不唤醒",
      slots: [],
    },
    {
      cmd: "/stop",
      group: GROUP_CONTROL,
      title: "中止当前执行",
      desc: "立即停止正在运行的助手回合（保留当前会话上下文）",
      aliases: ["停止", "中止", "stop", "abort"],
      mode: "control",
      modeLabel: "即刻生效",
      slots: [],
    },
    {
      cmd: "/clear",
      group: GROUP_CONTROL,
      title: "重置助手上下文",
      desc: "清空当前会话 ID（保留 MEMORY.md 长期记忆，需确认）",
      aliases: ["重置", "清空", "clear", "reset"],
      mode: "control",
      modeLabel: "即刻生效",
      slots: [],
    },
  ];
}

export function filterSlashCommands(
  commands: AssistantCommandSpec[],
  rawQuery: string,
): AssistantCommandSpec[] {
  const q = rawQuery.trim().replace(/^\/+/, "").trim().toLowerCase();
  if (!q) return [...commands];

  const scored: Array<{ spec: AssistantCommandSpec; rank: number; index: number }> = [];

  for (let i = 0; i < commands.length; i++) {
    const spec = commands[i]!;
    const cmdName = spec.cmd.replace(/^\/+/, "").toLowerCase();
    const titleLower = spec.title.toLowerCase();
    const descLower = spec.desc.toLowerCase();
    const exactAlias = spec.aliases.some((a) => a.toLowerCase() === q);
    const partialAlias = spec.aliases.some((a) => a.toLowerCase().includes(q));

    let rank = 0;
    if (cmdName === q) {
      rank = 1;
    } else if (cmdName.startsWith(q)) {
      rank = 2;
    } else if (exactAlias || titleLower.startsWith(q)) {
      rank = 3;
    } else if (cmdName.includes(q) || partialAlias || titleLower.includes(q)) {
      rank = 4;
    } else if (descLower.includes(q)) {
      rank = 5;
    }

    if (rank > 0) {
      scored.push({ spec, rank, index: i });
    }
  }

  scored.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index));
  return scored.map((entry) => entry.spec);
}

export function createInitialSlotValues(
  spec: AssistantCommandSpec,
  overrides?: Partial<SlotValuesMap>,
): SlotValuesMap {
  const values: SlotValuesMap = {};

  for (const slot of spec.slots) {
    values[slot.key] = Array.isArray(slot.defaultValue)
      ? [...slot.defaultValue]
      : slot.defaultValue;

    if (!overrides || !Object.prototype.hasOwnProperty.call(overrides, slot.key)) {
      continue;
    }

    const overrideVal = overrides[slot.key];
    if (overrideVal === undefined) continue;

    if (slot.type === "multi") {
      if (Array.isArray(overrideVal)) {
        const validItems = overrideVal.filter(
          (item): item is string => typeof item === "string" && slot.options.includes(item),
        );
        values[slot.key] = [...validItems];
      }
    } else if (slot.type === "select-custom") {
      if (typeof overrideVal === "string" && overrideVal.trim().length > 0) {
        values[slot.key] = overrideVal.trim();
      }
    } else if (slot.type === "select") {
      if (typeof overrideVal === "string" && slot.options.includes(overrideVal)) {
        values[slot.key] = overrideVal;
      }
    }
  }

  return values;
}

function cleanSlotScalar(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("不限")) {
    return "";
  }
  // Strip explanatory parentheticals like " (架构+研发+测试)" while preserving handle tags like "(@ajie)"
  return trimmed
    .replace(/\s*\((?!@)[^)]*\)$/, "")
    .replace(/\s*（(?!@)[^）]*）$/, "")
    .trim();
}

export function formatCommandTag(
  spec: AssistantCommandSpec,
  slotValues: SlotValuesMap,
): string {
  const parts: string[] = [spec.cmd];

  for (const slot of spec.slots) {
    const val = Object.prototype.hasOwnProperty.call(slotValues, slot.key)
      ? slotValues[slot.key]
      : slot.defaultValue;

    if (Array.isArray(val)) {
      const cleaned = val.map((item) => item.trim()).filter(Boolean);
      if (cleaned.length > 0) {
        parts.push(cleaned.join(" "));
      }
    } else if (typeof val === "string") {
      const cleaned = cleanSlotScalar(val);
      if (cleaned) {
        parts.push(cleaned);
      }
    }
  }

  return parts.join(" · ");
}

export function canSubmitGuidedCommand(
  spec: AssistantCommandSpec | null | undefined,
  draftText: string,
): boolean {
  const hasText = draftText.trim().length > 0;
  if (!spec) {
    return hasText;
  }
  if (spec.cmd === "/search" || spec.cmd === "/note") {
    return hasText;
  }
  return true;
}

export function composeCommandMessage(
  spec: AssistantCommandSpec,
  slotValues: SlotValuesMap,
  userText: string,
): string {
  const trimmed = userText.trim();

  if (spec.cmd === "/note") {
    return trimmed ? `/note ${trimmed}` : "/note";
  }

  if (spec.mode === "instant") {
    return `[${spec.cmd}]\n${trimmed || spec.instantPrompt || ""}`;
  }

  const tag = formatCommandTag(spec, slotValues);
  const body = trimmed || `请按「${tag}」直接执行。`;
  return `[${tag}]\n${body}`;
}

const NOTE_MESSAGE_RE = /^\s*\/note(?:$|\s)([\s\S]*)$/;
const COMMAND_HEADER_RE = /^\s*\[\s*(\/[a-zA-Z][\w-]*(?:$|[\s·][^\r\n\]]*)?)\s*\](?:\r?\n([\s\S]*))?$/;

export function parseHumanMessageContent(rawContent: string): ParsedHumanMessage {
  const noteMatch = NOTE_MESSAGE_RE.exec(rawContent);
  if (noteMatch) {
    return {
      kind: "note",
      cmdTag: null,
      body: (noteMatch[1] ?? "").trim(),
    };
  }

  const cmdMatch = COMMAND_HEADER_RE.exec(rawContent);
  if (cmdMatch && cmdMatch[1]) {
    return {
      kind: "command",
      cmdTag: cmdMatch[1].trim(),
      body: cmdMatch[2] ?? "",
    };
  }

  return {
    kind: "regular",
    cmdTag: null,
    body: rawContent,
  };
}

const CHANNEL_TAIL_CHAR_RE = /[a-zA-Z0-9_\u4e00-\u9fa5-]/;
const HANDLE_TAIL_CHAR_RE = /[a-zA-Z0-9_-]/;

function findMentionedProjectChannels(
  content: string,
  projectChannels: ChannelRecord[],
): ChannelRecord[] {
  if (!content.includes("#") || projectChannels.length === 0) {
    return [];
  }

  const lower = content.toLowerCase();
  const hits: Array<{ channel: ChannelRecord; index: number }> = [];

  for (const ch of projectChannels) {
    const nameLower = ch.name.toLowerCase();
    if (!nameLower) continue;

    let bestIndex = -1;
    for (const prefix of [`#${nameLower}`, `# ${nameLower}`]) {
      let fromIdx = 0;
      while (fromIdx < lower.length) {
        const idx = lower.indexOf(prefix, fromIdx);
        if (idx < 0) break;
        const afterChar = content[idx + prefix.length];
        if (afterChar === undefined || !CHANNEL_TAIL_CHAR_RE.test(afterChar)) {
          if (bestIndex < 0 || idx < bestIndex) {
            bestIndex = idx;
          }
          break;
        }
        fromIdx = idx + 1;
      }
    }

    if (bestIndex >= 0) {
      hits.push({ channel: ch, index: bestIndex });
    }
  }

  hits.sort((a, b) => a.index - b.index);
  return hits.map((h) => h.channel);
}

function mentionsWorkerAgent(content: string, workerAgents: AgentRecord[]): boolean {
  if (!content.includes("@")) return false;
  const lower = content.toLowerCase();

  for (const ag of workerAgents) {
    for (const token of [ag.handle.toLowerCase(), ag.name.trim().toLowerCase()]) {
      if (!token) continue;
      const needle = `@${token}`;
      let fromIdx = 0;
      while (fromIdx < lower.length) {
        const idx = lower.indexOf(needle, fromIdx);
        if (idx < 0) break;
        const afterChar = content[idx + needle.length];
        if (afterChar === undefined || !HANDLE_TAIL_CHAR_RE.test(afterChar)) {
          return true;
        }
        fromIdx = idx + 1;
      }
    }
  }
  return false;
}

export function deriveAssistantReceiptActions(
  content: string,
  workspace: { channels: ChannelRecord[]; agents: AgentRecord[] },
): AssistantReceiptAction[] {
  const trimmed = content.trim();
  if (!trimmed) return [];

  const projectChannels = workspace.channels.filter(
    (c) => !c.isDirect && c.name !== "assistant",
  );
  const workerAgents = workspace.agents.filter((a) => !a.isAssistant);

  const candidates: AssistantReceiptAction[] = [];

  // 1. Mentioned project #channel -> jump to channel + break down tasks for that channel
  const mentionedChannels = findMentionedProjectChannels(trimmed, projectChannels);
  const primaryChannel = mentionedChannels[0];
  if (primaryChannel) {
    candidates.push({
      key: `jump-channel:${primaryChannel.id}`,
      label: `前往 #${primaryChannel.name} ↗`,
      kind: "jump-channel",
      channelId: primaryChannel.id,
    });
    candidates.push({
      key: `guide-task:${primaryChannel.id}`,
      label: `为 #${primaryChannel.name} 拆解任务`,
      kind: "guide-command",
      cmd: "/task",
      presetSlots: { channel: `# ${primaryChannel.name}` },
    });
  }

  // 2. ROLE.md or @worker creation/configuration mentioned -> adjust ROLE.md
  const hasRoleKeyword = /role\.md/i.test(trimmed) || /agent\s+(?:create|update)\b/i.test(trimmed);
  const hasWorkerCreation =
    (mentionsWorkerAgent(trimmed, workerAgents) &&
      /(?:创建|新建|招募|初始化|配置|调整|更新|编组|职责|人设|队友|成员)/.test(trimmed)) ||
    (/@[a-zA-Z0-9_\u4e00-\u9fa5-]+/.test(trimmed) &&
      /(?:已创建|新建成员|招募|初始化.*(?:队友|成员)|职责边界)/.test(trimmed));

  if (hasRoleKeyword || hasWorkerCreation) {
    candidates.push({
      key: "guide-agent-role",
      label: "调整成员 ROLE.md",
      kind: "guide-command",
      cmd: "/agent",
      presetSlots: { action: "调整已有成员 ROLE.md" },
    });
  }

  // 3. Engine status / overview discussed -> scan engines + recruit new agent
  const hasEngineOrOverview =
    /raftlite\s+(?:overview|engine\b)/i.test(trimmed) ||
    /(?:本机引擎|本地引擎|可用引擎|引擎状态|引擎就绪|引擎诊断|认证状态|可用默认模型|推荐默认模型|推荐模型|全局盘点|环境与团队态盘点)/.test(
      trimmed,
    ) ||
    (/\b(?:claude|codex|kimi|opencode|dsh)\b/i.test(trimmed) &&
      /(?:引擎|模型|已就绪|已登录|未安装|未配置|认证)/.test(trimmed));

  if (hasEngineOrOverview) {
    candidates.push({
      key: "instant-engines",
      label: "扫描新引擎",
      kind: "instant-command",
      cmd: "/engines",
    });
    candidates.push({
      key: "guide-agent-new",
      label: "招新成员",
      kind: "guide-command",
      cmd: "/agent",
      presetSlots: { action: "新建成员" },
    });
  }

  // Deduplicate by key and semantic target (avoid showing two /agent actions together)
  const deduped: AssistantReceiptAction[] = [];
  const seenKeys = new Set<string>();
  const seenTargets = new Set<string>();

  for (const item of candidates) {
    const semanticTarget =
      item.kind === "jump-channel"
        ? `jump:${item.channelId ?? ""}`
        : item.kind === "open-agents"
          ? "open-agents"
          : `cmd:${item.cmd ?? item.key}`;

    if (seenKeys.has(item.key) || seenTargets.has(semanticTarget)) {
      continue;
    }
    seenKeys.add(item.key);
    seenTargets.add(semanticTarget);
    deduped.push(item);

    if (deduped.length >= 3) {
      break;
    }
  }

  return deduped;
}
