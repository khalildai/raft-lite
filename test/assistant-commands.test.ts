import { describe, expect, it } from "vitest";
import { buildAgentSystemPrompt } from "../src/core/agentGuide.ts";
import {
  ASSISTANT_PRESET_CHIPS,
  ASSISTANT_STARTER_BLUEPRINTS,
  buildAvailableCommands,
  canSubmitGuidedCommand,
  composeCommandMessage,
  createInitialSlotValues,
  deriveAssistantReceiptActions,
  filterSlashCommands,
  formatCommandTag,
  parseHumanMessageContent,
  type CommandWorkspaceContext,
} from "../src/shared/assistantCommands.ts";
import type { AgentRecord, ChannelRecord, EngineInfo } from "../src/shared/types.ts";

function makeAgents(): AgentRecord[] {
  return [
    {
      id: "ag_assistant",
      handle: "assistant",
      name: "助手",
      isAssistant: true,
      engine: "claude",
      model: "claude-sonnet-4-5",
      workdir: "~/.raftlite/agents/assistant",
      sessionId: null,
      status: "idle",
      createdAt: 1000,
    },
    {
      id: "ag_laozhou",
      handle: "laozhou",
      name: "老周",
      isAssistant: false,
      engine: "claude",
      model: null,
      workdir: "~/code/search-v2",
      sessionId: null,
      status: "idle",
      createdAt: 1001,
    },
    {
      id: "ag_ajie",
      handle: "ajie",
      name: "阿杰",
      isAssistant: false,
      engine: "codex",
      model: "gpt-5.4-codex",
      workdir: "~",
      sessionId: null,
      status: "idle",
      createdAt: 1002,
    },
    {
      id: "ag_xiaolin",
      handle: "xiaolin",
      name: "小林",
      isAssistant: false,
      engine: "kimi",
      model: null,
      workdir: "~/code/pay-gateway",
      sessionId: null,
      status: "idle",
      createdAt: 1003,
    },
  ];
}

function makeChannels(): ChannelRecord[] {
  return [
    {
      id: "ch_assistant",
      name: "assistant",
      isDirect: true,
      workdir: null,
      taskSeq: 0,
      agentIds: ["ag_assistant"],
      createdAt: 1000,
    },
    {
      id: "ch_search",
      name: "search-v2",
      isDirect: false,
      workdir: "~/code/search-v2",
      taskSeq: 2,
      openTaskCount: 1,
      agentIds: ["ag_laozhou", "ag_ajie"],
      createdAt: 1005,
    },
    {
      id: "ch_dev",
      name: "dev",
      isDirect: false,
      workdir: null,
      taskSeq: 0,
      openTaskCount: 0,
      agentIds: ["ag_ajie"],
      createdAt: 1006,
    },
  ];
}

function makeEngines(): EngineInfo[] {
  return [
    {
      id: "claude",
      name: "Claude Code",
      available: true,
      authenticated: true,
      models: [{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", isDefault: true }],
    },
    {
      id: "codex",
      name: "Codex CLI",
      available: true,
      authenticated: true,
      models: [{ id: "gpt-5.4-codex", name: "GPT-5.4 Codex", isDefault: true }],
    },
    {
      id: "opencode",
      name: "OpenCode",
      available: true,
      authenticated: false,
      models: [],
    },
    {
      id: "kimi",
      name: "Kimi CLI",
      available: false,
      authenticated: false,
      models: [],
    },
  ];
}

describe("assistantCommands model, matcher, composer, parser & receipt actions", () => {
  it("exports preset quick chips and cold-start blueprints aligned with prototype", () => {
    expect(ASSISTANT_PRESET_CHIPS.map((c) => c.cmd)).toEqual([
      "/team",
      "/agent",
      "/task",
      "/overview",
      "/engines",
    ]);
    expect(ASSISTANT_PRESET_CHIPS.filter((c) => c.showPlus).map((c) => c.cmd)).toEqual([
      "/team",
      "/agent",
      "/task",
    ]);
    expect(ASSISTANT_STARTER_BLUEPRINTS.map((b) => b.cmd)).toEqual([
      "/team",
      "/agent",
      "/overview",
    ]);
  });

  it("builds all 11 dynamic commands for Assistant room and adapts to cold-start empty state", () => {
    const richCtx: CommandWorkspaceContext = {
      isAssistantRoom: true,
      channels: makeChannels(),
      agents: makeAgents(),
      engines: makeEngines(),
    };
    const cmds = buildAvailableCommands(richCtx);
    expect(cmds.map((c) => c.cmd)).toEqual([
      "/team",
      "/agent",
      "/channel",
      "/task",
      "/overview",
      "/engines",
      "/search",
      "/memory",
      "/note",
      "/stop",
      "/clear",
    ]);

    const groups = new Set(cmds.map((c) => c.group));
    expect([...groups]).toEqual([
      "搭建与编组 · Build",
      "调度与洞察 · Manage",
      "记忆与会话控制 · Control",
    ]);

    // /team picks first real workdir (skipping "~" and assistant home) and authenticated engines
    const teamCmd = cmds.find((c) => c.cmd === "/team")!;
    const teamWorkdir = teamCmd.slots.find((s) => s.key === "workdir")!;
    expect(teamWorkdir.defaultValue).toBe("~/code/search-v2");
    expect(teamWorkdir.options).toEqual([
      "由助手询问或自动推断",
      "~/code/search-v2",
      "~/code/pay-gateway",
    ]);
    const teamEngine = teamCmd.slots.find((s) => s.key === "engine")!;
    expect(teamEngine.options).toEqual(["自动优选", "claude", "codex"]);

    // /agent includes target slot when workerAgents exist, excluding @assistant
    const agentCmd = cmds.find((c) => c.cmd === "/agent")!;
    const targetSlot = agentCmd.slots.find((s) => s.key === "target")!;
    expect(targetSlot.defaultValue).toBe("不限 (新建时忽略)");
    expect(targetSlot.options).toEqual([
      "不限 (新建时忽略)",
      "老周 (@laozhou)",
      "阿杰 (@ajie)",
      "小林 (@xiaolin)",
    ]);

    // /channel includes multi-select members up to 3 defaults
    const channelCmd = cmds.find((c) => c.cmd === "/channel")!;
    const membersSlot = channelCmd.slots.find((s) => s.key === "members")!;
    expect(membersSlot.type).toBe("multi");
    expect(membersSlot.defaultValue).toEqual(["@laozhou", "@ajie", "@xiaolin"]);

    // /task and /search list project channels (excluding #assistant)
    const taskCmd = cmds.find((c) => c.cmd === "/task")!;
    expect(taskCmd.mode).toBe("guided");
    expect(taskCmd.slots.find((s) => s.key === "channel")?.options).toEqual([
      "# search-v2",
      "# dev",
      "由助手自动匹配",
    ]);

    // Cold-start workspace: no workers, no project channels, unauthenticated or empty engines
    const unauthCtx: CommandWorkspaceContext = {
      isAssistantRoom: true,
      channels: [makeChannels()[0]!],
      agents: [makeAgents()[0]!],
      engines: [
        { id: "opencode", name: "OpenCode", available: true, authenticated: false, models: [] },
      ],
    };
    const coldCmds = buildAvailableCommands(unauthCtx);
    const coldTeam = coldCmds.find((c) => c.cmd === "/team")!;
    expect(coldTeam.slots.find((s) => s.key === "workdir")?.defaultValue).toBe(
      "由助手询问或自动推断",
    );
    expect(coldTeam.slots.find((s) => s.key === "workdir")?.options).toEqual([
      "由助手询问或自动推断",
      "~/workspace/app",
    ]);
    expect(coldTeam.slots.find((s) => s.key === "engine")?.options).toEqual([
      "自动优选",
      "opencode",
    ]);

    const coldAgent = coldCmds.find((c) => c.cmd === "/agent")!;
    expect(coldAgent.slots.find((s) => s.key === "action")?.options).toEqual(["新建成员"]);
    expect(coldAgent.slots.find((s) => s.key === "target")).toBeUndefined();

    const coldChannel = coldCmds.find((c) => c.cmd === "/channel")!;
    expect(coldChannel.slots.find((s) => s.key === "members")).toBeUndefined();
    expect(coldChannel.slots.find((s) => s.key === "workdir")?.defaultValue).toBe("不绑定目录");

    // Zero engines fallback -> ["claude", "codex", "kimi"]
    const zeroEngineCmds = buildAvailableCommands({
      isAssistantRoom: true,
      channels: [],
      agents: [],
      engines: [],
    });
    expect(
      zeroEngineCmds.find((c) => c.cmd === "/team")?.slots.find((s) => s.key === "engine")?.options,
    ).toEqual(["自动优选", "claude", "codex", "kimi"]);
  });

  it("builds only the 4 channel-scoped commands in regular project channels", () => {
    const projectCmds = buildAvailableCommands({
      isAssistantRoom: false,
      channels: makeChannels(),
      agents: makeAgents(),
      engines: makeEngines(),
      currentChannel: makeChannels()[1],
    });
    expect(projectCmds.map((c) => c.cmd)).toEqual(["/task", "/note", "/stop", "/clear"]);
    const taskCmd = projectCmds.find((c) => c.cmd === "/task")!;
    expect(taskCmd.mode).toBe("control");
    expect(taskCmd.modeLabel).toBe("打开面板");
    expect(taskCmd.slots).toEqual([]);
  });

  it("filters slash commands across English prefixes, Chinese aliases, titles, and descriptions", () => {
    const cmds = buildAvailableCommands({
      isAssistantRoom: true,
      channels: makeChannels(),
      agents: makeAgents(),
      engines: makeEngines(),
    });

    expect(filterSlashCommands(cmds, "")).toHaveLength(11);
    expect(filterSlashCommands(cmds, " / ")).toHaveLength(11);

    // Prefix match prioritized first
    const teHits = filterSlashCommands(cmds, "/te");
    expect(teHits[0]?.cmd).toBe("/team");

    // Chinese aliases & title keywords
    expect(filterSlashCommands(cmds, "团队")[0]?.cmd).toBe("/team");
    expect(filterSlashCommands(cmds, "招募")[0]?.cmd).toBe("/agent");
    expect(filterSlashCommands(cmds, "盘点")[0]?.cmd).toBe("/overview");
    expect(filterSlashCommands(cmds, "/扫描")[0]?.cmd).toBe("/engines");
    expect(filterSlashCommands(cmds, "记忆")[0]?.cmd).toBe("/memory");
    expect(filterSlashCommands(cmds, "备注")[0]?.cmd).toBe("/note");

    // Description match (SQLite FTS5)
    expect(filterSlashCommands(cmds, "fts5").map((c) => c.cmd)).toEqual(["/search"]);

    // Non-matching query
    expect(filterSlashCommands(cmds, "/nonexistent-xyz")).toEqual([]);
  });

  it("initializes slot values safely, formats tags cleanly, and validates submit readiness", () => {
    const cmds = buildAvailableCommands({
      isAssistantRoom: true,
      channels: makeChannels(),
      agents: makeAgents(),
      engines: makeEngines(),
    });
    const teamSpec = cmds.find((c) => c.cmd === "/team")!;
    const agentSpec = cmds.find((c) => c.cmd === "/agent")!;
    const channelSpec = cmds.find((c) => c.cmd === "/channel")!;
    const searchSpec = cmds.find((c) => c.cmd === "/search")!;
    const noteSpec = cmds.find((c) => c.cmd === "/note")!;

    // Deep-clone multi array default & apply valid overrides
    const chVals1 = createInitialSlotValues(channelSpec);
    (chVals1.members as string[]).push("@mutated");
    const chVals2 = createInitialSlotValues(channelSpec, {
      workdir: "~/custom/new-repo",
      members: ["@ajie", "@nonexistent"],
    });
    expect(chVals2.workdir).toBe("~/custom/new-repo");
    expect(chVals2.members).toEqual(["@ajie"]);

    // Invalid select option override is ignored in favor of default
    const agentVals = createInitialSlotValues(agentSpec, {
      action: "不存在的操作",
    });
    expect(agentVals.action).toBe("新建成员");

    // formatCommandTag strips explanatory parentheses, skips "不限...", and skips empty arrays
    expect(formatCommandTag(teamSpec, createInitialSlotValues(teamSpec))).toBe(
      "/team · 全栈三人组 · ~/code/search-v2 · 自动优选",
    );
    expect(formatCommandTag(agentSpec, agentVals)).toBe(
      "/agent · 新建成员 · 核心研发工程师 · 自动优选",
    );
    expect(
      formatCommandTag(agentSpec, {
        ...agentVals,
        action: "调整已有成员 ROLE.md",
        target: "阿杰 (@ajie)",
      }),
    ).toBe("/agent · 调整已有成员 ROLE.md · 核心研发工程师 · 自动优选 · 阿杰 (@ajie)");
    expect(
      formatCommandTag(channelSpec, {
        action: "新建频道",
        workdir: "不绑定目录",
        members: [],
      }),
    ).toBe("/channel · 新建频道 · 不绑定目录");

    // canSubmitGuidedCommand rules
    expect(canSubmitGuidedCommand(null, "   ")).toBe(false);
    expect(canSubmitGuidedCommand(null, "你好")).toBe(true);
    expect(canSubmitGuidedCommand(searchSpec, "")).toBe(false);
    expect(canSubmitGuidedCommand(searchSpec, "deadlock")).toBe(true);
    expect(canSubmitGuidedCommand(noteSpec, "  ")).toBe(false);
    expect(canSubmitGuidedCommand(noteSpec, "记录一下压测指标")).toBe(true);
    expect(canSubmitGuidedCommand(teamSpec, "")).toBe(true);
  });

  it("composes and parses command, note, regular, and multiline human messages accurately", () => {
    const cmds = buildAvailableCommands({
      isAssistantRoom: true,
      channels: makeChannels(),
      agents: makeAgents(),
      engines: makeEngines(),
    });
    const teamSpec = cmds.find((c) => c.cmd === "/team")!;
    const overviewSpec = cmds.find((c) => c.cmd === "/overview")!;
    const noteSpec = cmds.find((c) => c.cmd === "/note")!;

    // 1. Guided command with empty user text & custom multiline user text
    const teamDefaultMsg = composeCommandMessage(
      teamSpec,
      createInitialSlotValues(teamSpec),
      "",
    );
    expect(teamDefaultMsg).toBe(
      "[/team · 全栈三人组 · ~/code/search-v2 · 自动优选]\n请按「/team · 全栈三人组 · ~/code/search-v2 · 自动优选」直接执行。",
    );
    expect(parseHumanMessageContent(teamDefaultMsg)).toEqual({
      kind: "command",
      cmdTag: "/team · 全栈三人组 · ~/code/search-v2 · 自动优选",
      body: "请按「/team · 全栈三人组 · ~/code/search-v2 · 自动优选」直接执行。",
    });

    const teamMultilineMsg = composeCommandMessage(
      teamSpec,
      createInitialSlotValues(teamSpec),
      "第一行：搭建检索重构团队\n第二行：优先使用 vitest 验收",
    );
    expect(parseHumanMessageContent(teamMultilineMsg)).toEqual({
      kind: "command",
      cmdTag: "/team · 全栈三人组 · ~/code/search-v2 · 自动优选",
      body: "第一行：搭建检索重构团队\n第二行：优先使用 vitest 验收",
    });

    // 2. Instant command
    const overviewMsg = composeCommandMessage(overviewSpec, {}, "");
    expect(overviewMsg).toContain("[/overview]\n盘点一下当前本机所有引擎");
    expect(parseHumanMessageContent(overviewMsg)).toEqual({
      kind: "command",
      cmdTag: "/overview",
      body: overviewSpec.instantPrompt,
    });

    // 3. Silent /note command (preserves raw /note prefix for router.ts wake suppression)
    const noteMsg = composeCommandMessage(noteSpec, {}, "明天上午复盘 RRF 尾延迟\n附带监控截图");
    expect(noteMsg).toBe("/note 明天上午复盘 RRF 尾延迟\n附带监控截图");
    expect(parseHumanMessageContent(noteMsg)).toEqual({
      kind: "note",
      cmdTag: null,
      body: "明天上午复盘 RRF 尾延迟\n附带监控截图",
    });
    expect(parseHumanMessageContent("/note")).toEqual({
      kind: "note",
      cmdTag: null,
      body: "",
    });

    // 4. Regular messages (including bracketed file paths or mid-sentence command mentions)
    expect(parseHumanMessageContent("帮我看看 @ajie 刚才提交的改动")).toEqual({
      kind: "regular",
      cmdTag: null,
      body: "帮我看看 @ajie 刚才提交的改动",
    });
    expect(parseHumanMessageContent("[/etc/passwd] 不应该被解析成快捷命令")).toEqual({
      kind: "regular",
      cmdTag: null,
      body: "[/etc/passwd] 不应该被解析成快捷命令",
    });
  });

  it("derives up to 3 deduplicated receipt actions from Assistant replies", () => {
    const workspace = {
      channels: makeChannels(),
      agents: makeAgents(),
    };

    // Team creation reply mentioning #search-v2, @laozhou, and ROLE.md
    const teamReply =
      "已为你创建 `#search-v2` 并初始化队友 @laozhou 与 @ajie，职责边界已写入 `ROLE.md`。";
    const teamReceipts = deriveAssistantReceiptActions(teamReply, workspace);
    expect(teamReceipts).toHaveLength(3);
    expect(teamReceipts[0]).toEqual({
      key: "jump-channel:ch_search",
      label: "前往 #search-v2 ↗",
      kind: "jump-channel",
      channelId: "ch_search",
    });
    expect(teamReceipts[1]).toEqual({
      key: "guide-task:ch_search",
      label: "为 #search-v2 拆解任务",
      kind: "guide-command",
      cmd: "/task",
      presetSlots: { channel: "# search-v2" },
    });
    expect(teamReceipts[2]).toEqual({
      key: "guide-agent-role",
      label: "调整成员 ROLE.md",
      kind: "guide-command",
      cmd: "/agent",
      presetSlots: { action: "调整已有成员 ROLE.md" },
    });

    // Boundary check: #dev-team must NOT falsely match #dev
    const nonMatchingSlugReply = "已在说明文档中举例 `#dev-team` 命名规范。";
    expect(deriveAssistantReceiptActions(nonMatchingSlugReply, workspace)).toEqual([]);

    // Engine scan reply -> scan engines + recruit new member
    const engineReply =
      "已执行 `raftlite engine list --refresh`：本机 `claude` 与 `codex` 已登录就绪。";
    const engineReceipts = deriveAssistantReceiptActions(engineReply, workspace);
    expect(engineReceipts).toEqual([
      {
        key: "instant-engines",
        label: "扫描新引擎",
        kind: "instant-command",
        cmd: "/engines",
      },
      {
        key: "guide-agent-new",
        label: "招新成员",
        kind: "guide-command",
        cmd: "/agent",
        presetSlots: { action: "新建成员" },
      },
    ]);

    // Plain clarification reply -> empty receipts
    expect(deriveAssistantReceiptActions("请问你的代码仓库路径在哪里？", workspace)).toEqual([]);
  });

  it("enhances Chief Assistant system prompt with shortcut command header conventions without affecting workers", () => {
    const agents = makeAgents();
    const assistantPrompt = buildAgentSystemPrompt({
      agent: agents[0]!,
      rolePrompt: "",
      agentHomePath: "/tmp/raftlite/agents/assistant",
      cliPath: "/usr/local/bin/raftlite",
    });

    expect(assistantPrompt).toContain("## 快捷命令消息约定");
    expect(assistantPrompt).toContain("[/team · 配方 · 目录 · 引擎]");
    expect(assistantPrompt).toContain("[/overview]");
    expect(assistantPrompt).toContain("[/engines]");
    expect(assistantPrompt).toContain("[/task · 频道 · 方式 · 指派]");
    expect(assistantPrompt).toContain("Markdown 表格");

    const workerPrompt = buildAgentSystemPrompt({
      agent: agents[2]!,
      rolePrompt: "负责后端开发",
      agentHomePath: "/tmp/raftlite/agents/ajie",
      cliPath: "/usr/local/bin/raftlite",
    });
    expect(workerPrompt).not.toContain("## 快捷命令消息约定");
  });
});
