import { mkdtempSync, mkdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgentCli } from "../src/cli/agentCli.ts";
import { RealtimeEventBus } from "../src/core/eventBus.ts";
import { writeAgentCliWrapper, writeRuntimeInfo } from "../src/core/workspace.ts";
import { RaftLiteStore } from "../src/db/store.ts";
import { createApp } from "../src/server/app.ts";
import type {
  ActiveAgentTokenContext,
  AgentCoordinator,
  AgentStatus,
  EngineHost,
  EngineInfo,
  OverviewSnapshot,
  WakeRequest,
} from "../src/shared/types.ts";

class TestCoordinator implements AgentCoordinator {
  readonly wakes: WakeRequest[] = [];
  readonly stopCalls: string[] = [];
  readonly resetCalls: string[] = [];
  private readonly tokens = new Map<string, ActiveAgentTokenContext>();
  private readonly liveStates = new Map<
    string,
    { status: AgentStatus; activityDetail: string | null; lastError: string | null }
  >();

  enqueueWake(req: WakeRequest): void {
    this.wakes.push(req);
  }

  registerToken(token: string, ctx: ActiveAgentTokenContext): void {
    this.tokens.set(token, ctx);
  }

  resolveAgentToken(token: string): ActiveAgentTokenContext | null {
    return this.tokens.get(token) ?? null;
  }

  issueStaticAgentToken(agentId: string, triggerHops = 0): string {
    const token = `sk_agent_${agentId}_${triggerHops}`;
    this.tokens.set(token, { agentId, triggerHops });
    return token;
  }

  async stopAgentTurn(agentId: string): Promise<boolean> {
    this.stopCalls.push(agentId);
    const prev = this.liveStates.get(agentId);
    const wasWorking = prev?.status === "working";
    this.liveStates.set(agentId, { status: "idle", activityDetail: null, lastError: null });
    return wasWorking;
  }

  async resetAgentSession(agentId: string): Promise<void> {
    this.resetCalls.push(agentId);
    this.liveStates.set(agentId, { status: "idle", activityDetail: null, lastError: null });
  }

  setLiveState(
    agentId: string,
    state: { status: AgentStatus; activityDetail: string | null; lastError: string | null },
  ): void {
    this.liveStates.set(agentId, state);
  }

  getAgentLiveState(agentId: string): {
    status: AgentStatus;
    activityDetail: string | null;
    lastError: string | null;
  } {
    return (
      this.liveStates.get(agentId) ?? {
        status: "idle",
        activityDetail: null,
        lastError: null,
      }
    );
  }

  async shutdown(): Promise<void> {}
}

function createTestEngineHost(): { host: EngineHost; refreshCalls: boolean[] } {
  const refreshCalls: boolean[] = [];
  const engines: EngineInfo[] = [
    {
      id: "claude",
      name: "Claude Code",
      available: true,
      authenticated: true,
      models: [
        { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", isDefault: true },
        { id: "claude-opus-4-1", name: "Claude Opus 4.1" },
      ],
    },
    {
      id: "codex",
      name: "Codex CLI",
      available: true,
      authenticated: true,
      models: [{ id: "gpt-5.4-codex", name: "GPT-5.4 Codex", isDefault: true }],
    },
    {
      id: "kimi",
      name: "Kimi CLI",
      available: false,
      authenticated: false,
      statusNote: "未安装 kimi 可执行文件",
      models: [],
    },
  ];

  const host: EngineHost = {
    async listEngines(refresh = false) {
      refreshCalls.push(refresh);
      return engines;
    },
    async listModels(engineId: string) {
      return engines.find((e) => e.id === engineId)?.models ?? [];
    },
    async openSession() {
      throw new Error("Not used in CLI unit tests");
    },
  };

  return { host, refreshCalls };
}

describe("AI-Native CLI (7 domains, auto-discovery, 3-tier RBAC, safety & FTS5 search)", () => {
  let tempDir: string;
  let projDirA: string;
  let projDirB: string;
  let store: RaftLiteStore;
  let coordinator: TestCoordinator;
  let eventBus: RealtimeEventBus;
  let refreshCalls: boolean[];
  let app: ReturnType<typeof createApp>;
  const ownerToken = "sk_owner_test_secret_token_123456";

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "raftlite-ai-cli-"));
    projDirA = join(tempDir, "proj-alpha");
    projDirB = join(tempDir, "proj-beta");
    mkdirSync(projDirA, { recursive: true });
    mkdirSync(projDirB, { recursive: true });

    store = new RaftLiteStore(tempDir);
    coordinator = new TestCoordinator();
    eventBus = new RealtimeEventBus();
    const fakeEngines = createTestEngineHost();
    refreshCalls = fakeEngines.refreshCalls;

    app = createApp({
      store,
      engineHost: fakeEngines.host,
      coordinator,
      eventBus,
      ownerToken,
    });
  });

  afterEach(() => {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function execCli(
    argv: string[],
    env: NodeJS.ProcessEnv,
    stdinText?: string,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const outLines: string[] = [];
    const errLines: string[] = [];
    const fetchViaHono: typeof fetch = (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return Promise.resolve(app.request(url, init));
    };

    const code = await runAgentCli(argv, env, {
      ...(stdinText !== undefined
        ? { stdin: Object.assign(Readable.from([stdinText]), { isTTY: false }) }
        : {}),
      stdout: (line) => outLines.push(line),
      stderr: (line) => errLines.push(line),
      fetchImpl: fetchViaHono,
    });

    return {
      code,
      stdout: outLines.join("\n"),
      stderr: errLines.join("\n"),
    };
  }

  it("supports offline `manual [topic]` and `--help` without server, and auto-discovers runtime.json (0600)", async () => {
    const emptyHome = mkdtempSync(join(tmpdir(), "raftlite-empty-home-"));
    try {
      // 1. Offline manual & help work with zero server / tokens
      const fullManual = await execCli(["manual"], { RAFTLITE_HOME: emptyHome });
      expect(fullManual.code).toBe(0);
      expect(fullManual.stdout).toContain("raftlite AI-Native CLI 完整参考手册");
      expect(fullManual.stdout).toContain("raftlite overview");

      const agentManual = await execCli(["manual", "agent"], { RAFTLITE_HOME: emptyHome });
      expect(agentManual.code).toBe(0);
      expect(agentManual.stdout).toContain("raftlite manual · agent");
      expect(agentManual.stdout).toContain("raftlite agent create");

      const jsonManual = await execCli(["manual", "search", "--json"], { RAFTLITE_HOME: emptyHome });
      expect(jsonManual.code).toBe(0);
      expect(JSON.parse(jsonManual.stdout)).toMatchObject({ topic: "search" });

      const subHelp = await execCli(["channel", "--help"], { RAFTLITE_HOME: emptyHome });
      expect(subHelp.code).toBe(0);
      expect(subHelp.stdout).toContain("Usage:");

      // 2. Network command when no runtime.json exists returns exit code 1 + clear Chinese hint
      const missingServer = await execCli(["overview"], { RAFTLITE_HOME: emptyHome });
      expect(missingServer.code).toBe(1);
      expect(missingServer.stderr).toContain(
        "未检测到正在运行的 raft-lite 本地服务。请先运行 raftlite start 启动服务。",
      );

      // 3. writeRuntimeInfo writes 0600 permissions and allows zero-env auto-discovery
      writeRuntimeInfo(tempDir, {
        url: "http://raftlite.local",
        ownerToken,
        pid: process.pid,
        startedAt: Date.now(),
      });
      const mode = statSync(join(tempDir, "runtime.json")).mode & 0o777;
      expect(mode).toBe(0o600);

      const discovered = await execCli(["overview"], { RAFTLITE_HOME: tempDir });
      expect(discovered.code).toBe(0);
      expect(discovered.stdout).toContain("Scope: owner | Engines ready: 2/3 (claude, codex)");
      expect(discovered.stdout).toContain("Assistant: (未配置主助手)");
    } finally {
      rmSync(emptyHome, { recursive: true, force: true });
    }
  });

  it("exercises overview, engine, agent (stdin role, idempotency, stop/reset), channel, task logs & FTS5 search", async () => {
    writeRuntimeInfo(tempDir, {
      url: "http://raftlite.local",
      ownerToken,
      pid: process.pid,
      startedAt: Date.now(),
    });
    const ownerEnv: NodeJS.ProcessEnv = { RAFTLITE_HOME: tempDir };

    // 1. Engine introspection (`engine list --refresh` & `engine models claude`)
    const engList = await execCli(["engine", "list", "--refresh"], ownerEnv);
    expect(engList.code).toBe(0);
    expect(refreshCalls).toContain(true);
    expect(engList.stdout).toContain("claude (Claude Code) status=ready");
    expect(engList.stdout).toContain("kimi (Kimi CLI) status=not-installed");

    const engModels = await execCli(["engine", "models", "claude"], ownerEnv);
    expect(engModels.code).toBe(0);
    expect(engModels.stdout).toContain("claude-sonnet-4-5 (default)");
    expect(engModels.stdout).toContain("claude-opus-4-1");

    const unknownEng = await execCli(["engine", "models", "nonexistent"], ownerEnv);
    expect(unknownEng.code).toBe(1);
    expect(unknownEng.stderr).toContain("错误:");
    expect(unknownEng.stderr).toContain("提示:");

    // 2. Create Chief Assistant via CLI (`--assistant`) + verify `#assistant` channel auto-created
    const createAssistant = await execCli(
      [
        "agent",
        "create",
        "--name",
        "总管",
        "--handle",
        "assistant",
        "--engine",
        "claude",
        "--model",
        "claude-sonnet-4-5",
        "--assistant",
      ],
      ownerEnv,
    );
    expect(createAssistant.code).toBe(0);
    expect(createAssistant.stdout).toContain("agent @assistant (总管) created");

    const assistantRecord = store.getAssistantAgent(false)!;
    expect(assistantRecord.isAssistant).toBe(true);
    const assistantChannel = store.getChannel("assistant")!;
    expect(assistantChannel.isDirect).toBe(true);

    // Issue assistant token so the Chief Assistant orchestrates the rest of the team!
    const assistantToken = "sk_agent_assistant_live";
    coordinator.registerToken(assistantToken, {
      agentId: assistantRecord.id,
      defaultChannelId: assistantChannel.id,
      triggerHops: 0,
    });
    const assistantEnv: NodeJS.ProcessEnv = {
      RAFTLITE_URL: "http://raftlite.local",
      RAFTLITE_TOKEN: assistantToken,
    };

    // 3. Assistant creates worker @ajie with multiline ROLE.md piped via non-TTY stdin!
    const createAjie = await execCli(
      [
        "agent",
        "create",
        "--name",
        "阿杰",
        "--handle",
        "ajie",
        "--engine",
        "codex",
        "--model",
        "gpt-5.4-codex",
        "--workdir",
        projDirA,
      ],
      assistantEnv,
      "你是资深后端与搜索引擎工程师。\n每次改动必须运行 vitest 验证。\n",
    );
    expect(createAjie.code).toBe(0);
    expect(createAjie.stdout).toContain("agent @ajie (阿杰) created [codex/gpt-5.4-codex]");

    // Idempotency: re-running `agent create` with `--handle ajie` returns existing agent, NOT `ajie-2`!
    const dupAjie = await execCli(
      ["agent", "create", "--name", "阿杰", "--handle", "ajie", "--engine", "codex", "--json"],
      assistantEnv,
    );
    expect(dupAjie.code).toBe(0);
    const dupAjieJson = JSON.parse(dupAjie.stdout) as { existed: boolean; agent: { handle: string } };
    expect(dupAjieJson.existed).toBe(true);
    expect(dupAjieJson.agent.handle).toBe("ajie");
    expect(store.listAgents(false)).toHaveLength(2);

    // Assistant creates second worker @xiaomei
    const createXiaomei = await execCli(
      [
        "agent",
        "create",
        "--name",
        "小美",
        "--handle",
        "xiaomei",
        "--engine",
        "claude",
        "--workdir",
        projDirA,
        "--role",
        "你是测试与质量保障专家。",
      ],
      assistantEnv,
    );
    expect(createXiaomei.code).toBe(0);

    // `agent show @ajie` displays metadata + ROLE.md + MEMORY.md preview
    const showAjie = await execCli(["agent", "show", "@ajie"], assistantEnv);
    expect(showAjie.code).toBe(0);
    expect(showAjie.stdout).toContain("@ajie (阿杰)");
    expect(showAjie.stdout).toContain("--- ROLE.md ---");
    expect(showAjie.stdout).toContain("你是资深后端与搜索引擎工程师。");
    expect(showAjie.stdout).toContain("--- MEMORY.md ---");

    // `agent update`, `agent stop` (preserves sessionId), and `agent reset` (clears sessionId)
    const ajieRecord = store.getAgent("ajie", false)!;
    store.updateAgentSession(ajieRecord.id, "sess_keep_me");
    coordinator.setLiveState(ajieRecord.id, {
      status: "working",
      activityDetail: "$ pnpm test",
      lastError: null,
    });

    const stopRes = await execCli(["agent", "stop", "@ajie"], assistantEnv);
    expect(stopRes.code).toBe(0);
    expect(coordinator.stopCalls).toContain(ajieRecord.id);
    expect(store.getAgent(ajieRecord.id, false)?.sessionId).toBe("sess_keep_me");

    const resetRes = await execCli(["agent", "reset", "@ajie"], assistantEnv);
    expect(resetRes.code).toBe(0);
    expect(coordinator.resetCalls).toContain(ajieRecord.id);
    expect(store.getAgent(ajieRecord.id, false)?.sessionId).toBeNull();

    const updAgent = await execCli(
      ["agent", "update", "@ajie", "--name", "阿杰Pro", "--workdir", projDirB],
      assistantEnv,
    );
    expect(updAgent.code).toBe(0);
    expect(updAgent.stdout).toContain("agent @ajie (阿杰Pro) updated");

    // 4. Channel create (comma/space handles), idempotency, update (--add / --remove), list, show
    const createCh = await execCli(
      [
        "channel",
        "create",
        "--name",
        "#search-v2",
        "--workdir",
        projDirA,
        "--agents",
        "@ajie, @xiaomei",
      ],
      assistantEnv,
    );
    expect(createCh.code).toBe(0);
    expect(createCh.stdout).toContain("channel #search-v2 created");

    // Idempotent `channel create` returns existing `#search-v2` instead of creating `#search-v2-2`
    const dupCh = await execCli(
      ["channel", "create", "--name", "search-v2", "--json"],
      assistantEnv,
    );
    expect(dupCh.code).toBe(0);
    const dupChJson = JSON.parse(dupCh.stdout) as { existed: boolean; channel: { name: string } };
    expect(dupChJson.existed).toBe(true);
    expect(dupChJson.channel.name).toBe("search-v2");
    expect(store.getChannel("search-v2-2")).toBeNull();

    const updCh = await execCli(
      ["channel", "update", "#search-v2", "--remove", "@xiaomei", "--workdir", projDirB],
      assistantEnv,
    );
    expect(updCh.code).toBe(0);
    expect(store.getChannel("search-v2")?.agentIds).toEqual([ajieRecord.id]);

    const addBackCh = await execCli(
      ["channel", "update", "#search-v2", "--add", "@xiaomei"],
      assistantEnv,
    );
    expect(addBackCh.code).toBe(0);
    expect(store.getChannel("search-v2")?.agentIds).toHaveLength(2);

    const listCh = await execCli(["channel", "list"], assistantEnv);
    expect(listCh.code).toBe(0);
    expect(listCh.stdout).toContain("#search-v2");
    expect(listCh.stdout).toContain("@ajie,@xiaomei");

    const showCh = await execCli(["channel", "show", "#search-v2"], assistantEnv);
    expect(showCh.code).toBe(0);
    expect(showCh.stdout).toContain("members: @ajie, @xiaomei");

    // 5. Tasks & execution logs (`task create`, `task list --all`, `task update`, `task show`)
    coordinator.wakes.length = 0;
    const createTask = await execCli(
      [
        "task",
        "create",
        "--channel",
        "#search-v2",
        "--title",
        "实现 SQLite FTS5 向量与全文混合检索架构",
        "--assign",
        "@ajie",
      ],
      assistantEnv,
    );
    expect(createTask.code).toBe(0);
    expect(createTask.stdout).toContain("task #1 created [todo]");
    // Assistant assigning task to @ajie wakes @ajie!
    expect(coordinator.wakes.some((w) => w.agentId === ajieRecord.id)).toBe(true);

    const searchCh = store.getChannel("search-v2")!;
    const task1 = store.getTaskByChannelAndNumber(searchCh.id, 1)!;
    store.appendTaskLog({
      taskId: task1.id,
      agentId: ajieRecord.id,
      stepKind: "read",
      detail: "src/db/store.ts",
    });
    store.appendTaskLog({
      taskId: task1.id,
      agentId: ajieRecord.id,
      stepKind: "edit",
      detail: "src/db/store.ts (+42 -5)",
    });
    store.appendTaskLog({
      taskId: task1.id,
      agentId: ajieRecord.id,
      stepKind: "bash",
      detail: "$ pnpm vitest run",
    });

    const showTask = await execCli(
      ["task", "show", "1", "--channel", "#search-v2"],
      assistantEnv,
    );
    expect(showTask.code).toBe(0);
    expect(showTask.stdout).toContain("title: 实现 SQLite FTS5 向量与全文混合检索架构");
    expect(showTask.stdout).toContain("assignee: @ajie");
    expect(showTask.stdout).toContain("[read] src/db/store.ts");
    expect(showTask.stdout).toContain("[edit] src/db/store.ts (+42 -5)");
    expect(showTask.stdout).toContain("[bash] $ pnpm vitest run");

    const allTasks = await execCli(["task", "list", "--all", "--assign", "@ajie"], assistantEnv);
    expect(allTasks.code).toBe(0);
    expect(allTasks.stdout).toContain("[#search-v2] #1 [todo]");

    // 6. Overview (`status` alias + `--json` global flag + error diagnostics)
    coordinator.setLiveState(ajieRecord.id, {
      status: "error",
      activityDetail: null,
      lastError: "API 速率限制 429",
    });
    const statusText = await execCli(["status"], assistantEnv);
    expect(statusText.code).toBe(0);
    expect(statusText.stdout).toContain("Scope: assistant | Engines ready: 2/3");
    expect(statusText.stdout).toContain("error=API 速率限制 429");
    expect(statusText.stdout).toContain("#search-v2");
    expect(statusText.stdout).toContain("tasks: todo=1 doing=0 done=0");

    const overviewJsonRes = await execCli(["--json", "overview"], ownerEnv);
    expect(overviewJsonRes.code).toBe(0);
    const snap = JSON.parse(overviewJsonRes.stdout) as OverviewSnapshot;
    expect(snap.scope).toBe("owner");
    expect(snap.engines.readyCount).toBe(2);
    expect(snap.channels.some((c) => c.name === "search-v2")).toBe(true);

    // 7. `send`, `read`, and `search` (Chinese & English via SQLite FTS5)
    const sendCn = await execCli(
      [
        "send",
        "--channel",
        "#search-v2",
        "已完成复合索引与向量检索架构改造，解决了 PostgreSQL deadlock 死锁问题",
      ],
      ownerEnv,
    );
    expect(sendCn.code).toBe(0);

    const searchCn = await execCli(["search", "向量检索架构"], assistantEnv);
    expect(searchCn.code).toBe(0);
    expect(searchCn.stdout).toContain("[#search-v2");
    expect(searchCn.stdout).toContain("向量检索架构");

    const searchEn = await execCli(
      ["search", "deadlock", "--channel", "#search-v2", "--json"],
      assistantEnv,
    );
    expect(searchEn.code).toBe(0);
    const searchEnData = JSON.parse(searchEn.stdout) as { hits: Array<{ content: string }> };
    expect(searchEnData.hits).toHaveLength(1);
    expect(searchEnData.hits[0]?.content).toContain("PostgreSQL deadlock");
  });

  it("enforces 3-tier permissions (worker isolation, assistant CONFIRM_REQUIRED, owner --yes) & validateSafeWorkdir", async () => {
    writeRuntimeInfo(tempDir, {
      url: "http://raftlite.local",
      ownerToken,
      pid: process.pid,
      startedAt: Date.now(),
    });
    const ownerEnv: NodeJS.ProcessEnv = { RAFTLITE_HOME: tempDir };

    // Setup assistant + 2 workers + 2 channels (#team-dev with @ajie, #secret-ops without @ajie)
    const { assistant, channel: assistantCh } = store.setupAssistant({
      name: "参谋长",
      engine: "claude",
    });
    const ajie = store.createAgent({
      name: "阿杰",
      handle: "ajie",
      engine: "codex",
      workdir: projDirA,
    });
    const opsBot = store.createAgent({
      name: "运维专家",
      handle: "ops",
      engine: "claude",
      workdir: projDirB,
    });

    const devCh = store.createChannel({
      name: "team-dev",
      workdir: projDirA,
      agentIds: [ajie.id],
    });
    const secretCh = store.createChannel({
      name: "secret-ops",
      workdir: projDirB,
      agentIds: [opsBot.id],
    });

    store.insertMessage({
      channelId: secretCh.id,
      senderKind: "human",
      senderId: "me",
      content: "生产环境数据库轮换密钥记录 production-rotation-plan",
      hops: 0,
    });
    store.createTask({
      channelId: secretCh.id,
      title: "机密运维巡检任务",
      assigneeId: opsBot.id,
    });

    const assistantToken = "sk_assistant_tok";
    coordinator.registerToken(assistantToken, {
      agentId: assistant.id,
      defaultChannelId: assistantCh.id,
      triggerHops: 0,
    });
    const assistantEnv: NodeJS.ProcessEnv = {
      RAFTLITE_URL: "http://raftlite.local",
      RAFTLITE_TOKEN: assistantToken,
    };

    const workerToken = "sk_worker_ajie_tok";
    coordinator.registerToken(workerToken, {
      agentId: ajie.id,
      defaultChannelId: devCh.id,
      triggerHops: 0,
    });
    const workerEnv: NodeJS.ProcessEnv = {
      RAFTLITE_URL: "http://raftlite.local",
      RAFTLITE_TOKEN: workerToken,
    };

    // --- A. validateSafeWorkdir blocks `/` and `~/.ssh` ---
    const rootBlockAgent = await execCli(
      ["agent", "create", "--name", "危险Agent", "--engine", "claude", "--workdir", "/"],
      ownerEnv,
    );
    expect(rootBlockAgent.code).toBe(1);
    expect(rootBlockAgent.stderr).toContain("错误:");
    expect(rootBlockAgent.stderr).toContain("安全拦截");
    expect(rootBlockAgent.stderr).toContain("提示:");

    const sshDir = join(homedir(), ".ssh");
    const sshBlockChannel = await execCli(
      ["channel", "create", "--name", "bad-ssh", "--workdir", "~/.ssh"],
      assistantEnv,
    );
    expect(sshBlockChannel.code).toBe(1);
    expect(sshBlockChannel.stderr).toContain(sshDir);
    expect(sshBlockChannel.stderr).toContain("提示:");

    // --- B. Worker cannot invoke control-plane or access unjoined channels ---
    const workerEngine = await execCli(["engine", "list"], workerEnv);
    expect(workerEngine.code).toBe(1);
    expect(workerEngine.stderr).toContain("权限不足");

    const workerCreateAgent = await execCli(
      ["agent", "create", "--name", "私募队友", "--engine", "claude"],
      workerEnv,
    );
    expect(workerCreateAgent.code).toBe(1);
    expect(workerCreateAgent.stderr).toContain("权限不足");

    const workerCreateChannel = await execCli(
      ["channel", "create", "--name", "rogue-ch"],
      workerEnv,
    );
    expect(workerCreateChannel.code).toBe(1);
    expect(workerCreateChannel.stderr).toContain("权限不足");

    const workerReadSecret = await execCli(["read", "--channel", "#secret-ops"], workerEnv);
    expect(workerReadSecret.code).toBe(1);
    expect(workerReadSecret.stderr).toContain("不是频道 #secret-ops 的成员");
    expect(workerReadSecret.stderr).toContain("提示:");

    const workerSendSecret = await execCli(
      ["send", "--channel", "#secret-ops", "试图越权发言"],
      workerEnv,
    );
    expect(workerSendSecret.code).toBe(1);

    // Worker global search & task list --all never leak `#secret-ops`
    const workerSearch = await execCli(["search", "production-rotation-plan"], workerEnv);
    expect(workerSearch.code).toBe(0);
    expect(workerSearch.stdout).toContain("(no matches");
    expect(workerSearch.stdout).not.toContain("密钥记录");

    const workerAllTasks = await execCli(["task", "list", "--all"], workerEnv);
    expect(workerAllTasks.code).toBe(0);
    expect(workerAllTasks.stdout).not.toContain("机密运维巡检任务");

    // --- C. Destructive Delete Guard: Assistant -> CONFIRM_REQUIRED, Owner requires `--yes` ---
    const assistantDelAgent = await execCli(
      ["agent", "delete", "@ops", "--yes", "--json"],
      assistantEnv,
    );
    expect(assistantDelAgent.code).toBe(1);
    expect(JSON.parse(assistantDelAgent.stdout)).toMatchObject({ code: "CONFIRM_REQUIRED" });
    expect(assistantDelAgent.stderr).toContain("CONFIRM_REQUIRED");
    expect(store.getAgent("ops", false)).not.toBeNull();

    const assistantDelChannel = await execCli(
      ["channel", "delete", "#secret-ops", "--yes", "--json"],
      assistantEnv,
    );
    expect(assistantDelChannel.code).toBe(1);
    expect(JSON.parse(assistantDelChannel.stdout)).toMatchObject({ code: "CONFIRM_REQUIRED" });
    expect(store.getChannel("secret-ops")).not.toBeNull();

    // Owner without `--yes` is also guarded against accidental deletion
    const ownerDelNoYes = await execCli(["agent", "delete", "@ops"], ownerEnv);
    expect(ownerDelNoYes.code).toBe(1);
    expect(ownerDelNoYes.stderr).toContain("--yes");
    expect(store.getAgent("ops", false)).not.toBeNull();

    // Owner WITH `--yes` succeeds cleanly for both channel and agent deletion
    const ownerDelChannel = await execCli(["channel", "delete", "#secret-ops", "--yes"], ownerEnv);
    expect(ownerDelChannel.code).toBe(0);
    expect(ownerDelChannel.stdout).toContain("channel #secret-ops deleted");
    expect(store.getChannel("secret-ops")).toBeNull();

    const ownerDelAgent = await execCli(["agent", "delete", "@ops", "--yes"], ownerEnv);
    expect(ownerDelAgent.code).toBe(0);
    expect(ownerDelAgent.stdout).toContain("agent @ops deleted");
    expect(store.getAgent("ops", false)).toBeNull();
  });

  it("authenticates as the agent via RAFTLITE_AGENT_AUTH_FILE even when RAFTLITE_TOKEN is stripped", async () => {
    writeRuntimeInfo(tempDir, {
      url: "http://raftlite.local",
      ownerToken,
      pid: process.pid,
      startedAt: Date.now(),
    });

    const assistant = store.createAgent({
      name: "助手",
      handle: "assistant",
      engine: "dsh",
      workdir: projDirA,
      isAssistant: true,
    });
    const assistantCh = store.ensureAssistantChannel(assistant.id);
    const agentToken = "sk_agent_dsh_wrapper_test";
    coordinator.registerToken(agentToken, {
      agentId: assistant.id,
      defaultChannelId: assistantCh.id,
      triggerHops: 0,
    });

    const wrapped = writeAgentCliWrapper(tempDir, join(tempDir, "dist/cli/main.js"), {
      agentId: assistant.id,
      url: "http://raftlite.local",
      token: agentToken,
    });
    expect(statSync(wrapped.authFilePath).mode & 0o777).toBe(0o600);

    // Simulate an engine subprocess (like DSH) that stripped RAFTLITE_TOKEN/RAFTLITE_URL
    // while runtime.json with ownerToken exists in RAFTLITE_HOME!
    const strippedWrapperEnv: NodeJS.ProcessEnv = {
      RAFTLITE_HOME: tempDir,
      RAFTLITE_AGENT_AUTH_FILE: wrapped.authFilePath,
    };

    const readRes = await execCli(["read"], strippedWrapperEnv);
    expect(readRes.code).toBe(0);

    const sendRes = await execCli(["send", "已完成创建任务汇报"], strippedWrapperEnv);
    expect(sendRes.code).toBe(0);

    const msgs = store.listMessages(assistantCh.id, 10);
    const last = msgs[msgs.length - 1]!;
    expect(last.senderKind).toBe("agent");
    expect(last.senderId).toBe(assistant.id);
    expect(last.senderName).toBe("助手");

    // And if authFilePath is corrupted/missing, it MUST fail rather than impersonating ownerToken!
    const brokenEnv: NodeJS.ProcessEnv = {
      RAFTLITE_HOME: tempDir,
      RAFTLITE_AGENT_AUTH_FILE: join(tempDir, "agent-tokens", "missing.json"),
    };
    const brokenRes = await execCli(["send", "不应变成人类身份"], brokenEnv);
    expect(brokenRes.code).toBe(1);
  });
});
