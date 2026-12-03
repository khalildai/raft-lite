import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAgentCli } from "../src/cli/agentCli.ts";
import { RealtimeEventBus } from "../src/core/eventBus.ts";
import { computeWakeTargets } from "../src/core/router.ts";
import { RaftLiteStore } from "../src/db/store.ts";
import { createApp } from "../src/server/app.ts";
import type {
  ActiveAgentTokenContext,
  AgentCoordinator,
  AgentStatus,
  EngineHost,
  EngineInfo,
  RealtimeEvent,
  WakeRequest,
} from "../src/shared/types.ts";

class FakeCoordinator implements AgentCoordinator {
  readonly wakes: WakeRequest[] = [];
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
    const token = `tok_${agentId}_${triggerHops}`;
    this.tokens.set(token, { agentId, triggerHops });
    return token;
  }

  async stopAgentTurn(_agentId: string): Promise<boolean> {
    return false;
  }

  async resetAgentSession(agentId: string): Promise<void> {
    this.resetCalls.push(agentId);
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

function createFakeEngineHost(): { host: EngineHost; refreshCalls: boolean[] } {
  const refreshCalls: boolean[] = [];
  const engines: EngineInfo[] = [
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
      models: [{ id: "gpt-5-codex", name: "GPT-5 Codex", isDefault: true }],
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
      throw new Error("Not used in server unit tests");
    },
  };

  return { host, refreshCalls };
}

describe("Raft Lite Router, HTTP/SSE Server & Agent CLI", () => {
  let tempDir: string;
  let store: RaftLiteStore;
  let coordinator: FakeCoordinator;
  let eventBus: RealtimeEventBus;
  let events: RealtimeEvent[];
  let refreshCalls: boolean[];
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "raftlite-server-test-"));
    store = new RaftLiteStore(tempDir);
    coordinator = new FakeCoordinator();
    eventBus = new RealtimeEventBus();
    events = [];
    eventBus.subscribe((ev) => events.push(ev));
    const fakeEngine = createFakeEngineHost();
    refreshCalls = fakeEngine.refreshCalls;
    app = createApp({
      store,
      engineHost: fakeEngine.host,
      coordinator,
      eventBus,
    });
  });

  afterEach(() => {
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("routes human and agent messages accurately (@handle, @中文名, /note, broadcast, and hops >= 4 loop guard)", async () => {
    // Create 3 agents (2 in channel, 1 outside channel)
    const ajieRes = await app.request("/api/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "阿杰",
        handle: "ajie",
        engine: "claude",
        workdir: tempDir,
      }),
    });
    expect(ajieRes.status).toBe(201);
    const ajie = (await ajieRes.json()) as { id: string; handle: string };
    expect(ajie.handle).toBe("ajie");

    const ajie2Res = await app.request("/api/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "阿杰2",
        handle: "ajie-2",
        engine: "codex",
        workdir: tempDir,
      }),
    });
    const ajie2 = (await ajie2Res.json()) as { id: string; handle: string };
    expect(ajie2.handle).toBe("ajie-2");

    const outsiderRes = await app.request("/api/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "外部成员",
        handle: "outsider",
        engine: "claude",
        workdir: tempDir,
      }),
    });
    const outsider = (await outsiderRes.json()) as { id: string };

    // Create channel with ajie & ajie-2
    const chRes = await app.request("/api/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "search-v2",
        workdir: tempDir,
        agentIds: [ajie.id, ajie2.id],
      }),
    });
    expect(chRes.status).toBe(201);
    const ch = (await chRes.json()) as { id: string; name: string };
    expect(ch.name).toBe("search-v2");

    // 1. /note from human -> wakes nobody
    const noteRes = await app.request(`/api/channels/${ch.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "  /note 先记一下压测指标" }),
    });
    expect(noteRes.status).toBe(200);
    const noteBody = (await noteRes.json()) as { wokenAgentIds: string[] };
    expect(noteBody.wokenAgentIds).toEqual([]);
    expect(coordinator.wakes).toHaveLength(0);

    // 2. Human message without @mention (even containing email address) -> wakes ALL channel members, not outsider
    const broadcastRes = await app.request(`/api/channels/search-v2/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "大家看下报错日志 contact dev@ajie.com" }),
    });
    const broadcastBody = (await broadcastRes.json()) as { wokenAgentIds: string[] };
    expect(broadcastBody.wokenAgentIds).toEqual([ajie.id, ajie2.id]);
    expect(broadcastBody.wokenAgentIds).not.toContain(outsider.id);
    expect(coordinator.wakes).toHaveLength(2);

    // 3. Human message with @handle boundary (@ajie-2 should NOT wake @ajie)
    coordinator.wakes.length = 0;
    const handleRes = await app.request(`/api/channels/${ch.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "交给 @AJIE-2 来写压测脚本" }),
    });
    const handleBody = (await handleRes.json()) as { wokenAgentIds: string[] };
    expect(handleBody.wokenAgentIds).toEqual([ajie2.id]);
    expect(coordinator.wakes).toHaveLength(1);
    expect(coordinator.wakes[0]?.agentId).toBe(ajie2.id);

    // 4. Human message with @中文名 without spaces (`请@阿杰看看`) -> wakes ONLY ajie
    coordinator.wakes.length = 0;
    const cnRes = await app.request(`/api/channels/${ch.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "这个问题请@阿杰看看查询优化" }),
    });
    const cnBody = (await cnRes.json()) as { wokenAgentIds: string[] };
    expect(cnBody.wokenAgentIds).toEqual([ajie.id]);
    expect(coordinator.wakes).toHaveLength(1);

    // 5. System message -> wakes nobody
    const sysMsg = store.insertMessage({
      channelId: ch.id,
      senderKind: "system",
      senderId: "system",
      content: "@ajie system alert",
      hops: 0,
    });
    expect(computeWakeTargets({ store, channelId: ch.id, message: sysMsg })).toEqual([]);

    // 6. Agent plain reply without @mention -> wakes nobody
    const plainAgentMsg = store.insertMessage({
      channelId: ch.id,
      senderKind: "agent",
      senderId: ajie.id,
      content: "我已经修复完查询逻辑了。",
      hops: 1,
    });
    expect(computeWakeTargets({ store, channelId: ch.id, message: plainAgentMsg })).toEqual([]);

    // 7. Agent reply mentioning teammate with hops=3 (< 4) -> wakes teammate
    const handoffMsg = store.insertMessage({
      channelId: ch.id,
      senderKind: "agent",
      senderId: ajie.id,
      content: "请 @ajie-2 帮忙跑一下回归测试",
      hops: 3,
    });
    expect(computeWakeTargets({ store, channelId: ch.id, message: handoffMsg })).toEqual([
      {
        agentId: ajie2.id,
        channelId: ch.id,
        triggerSeq: handoffMsg.seq,
        triggerHops: 3,
      },
    ]);

    // 8. Loop guard: Agent reply mentioning teammate at hops=4 (>= MAX_AGENT_HOPS) -> returns []
    const cappedMsg = store.insertMessage({
      channelId: ch.id,
      senderKind: "agent",
      senderId: ajie2.id,
      content: "@ajie 我这边还有个问题",
      hops: 4,
    });
    expect(computeWakeTargets({ store, channelId: ch.id, message: cappedMsg })).toEqual([]);
  });

  it("enforces Held-Draft 409 gate until read or force:true, and executes CLI read/send/task commands end-to-end", async () => {
    const ajie = store.createAgent({
      name: "阿杰",
      handle: "ajie",
      engine: "claude",
      workdir: tempDir,
    });
    const xiaomei = store.createAgent({
      name: "小美",
      handle: "xiaomei",
      engine: "codex",
      workdir: tempDir,
    });
    const ch = store.createChannel({
      name: "backend",
      workdir: tempDir,
      agentIds: [ajie.id, xiaomei.id],
    });

    const token = "tok_ajie_active";
    coordinator.registerToken(token, {
      agentId: ajie.id,
      defaultChannelId: ch.id,
      triggerHops: 0,
    });

    const fetchViaHono: typeof fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return Promise.resolve(app.request(url, init));
    };

    const cliEnv: NodeJS.ProcessEnv = {
      RAFTLITE_URL: "http://raftlite.local",
      RAFTLITE_TOKEN: token,
    };

    // Unauthenticated request to /agent-api/read returns 401
    const unauthRes = await app.request("/agent-api/read?channel=backend");
    expect(unauthRes.status).toBe(401);

    // Human posts a new message after channel creation -> ajie has NOT read it yet!
    const humanMsg = store.insertMessage({
      channelId: ch.id,
      senderKind: "human",
      senderId: "me",
      content: "稍等，先别改 schema，只改索引！",
      hops: 0,
    });
    expect(store.getAgentReadCursor(ch.id, ajie.id)).toBe(0);

    // Ajie tries `raftlite send` BEFORE reading -> blocked by Held-Draft 409 (CLI exit code 2!)
    const heldOut: string[] = [];
    const heldErr: string[] = [];
    const heldCode = await runAgentCli(
      ["send", "--channel", "#backend", "我准备修改 schema 了"],
      cliEnv,
      {
        stdout: (l) => heldOut.push(l),
        stderr: (l) => heldErr.push(l),
        fetchImpl: fetchViaHono,
      },
    );
    expect(heldCode).toBe(2);
    expect(heldErr.join("\n")).toContain("尚未读取的新消息");
    expect(heldErr.join("\n")).toContain("只改索引");
    // Ensure message was NOT inserted into store
    expect(store.listMessages(ch.id)).toHaveLength(1);

    // Ajie runs `raftlite read --channel "#backend"` -> prints message and advances cursor!
    const readOut: string[] = [];
    const readCode = await runAgentCli(["read", "--channel", "#backend", "--limit", "10"], cliEnv, {
      stdout: (l) => readOut.push(l),
      stderr: () => {},
      fetchImpl: fetchViaHono,
    });
    expect(readCode).toBe(0);
    expect(readOut.join("\n")).toContain(`[seq=${humanMsg.seq}`);
    expect(readOut.join("\n")).toContain("from=@me] 稍等，先别改 schema，只改索引！");
    expect(store.getAgentReadCursor(ch.id, ajie.id)).toBe(humanMsg.seq);

    // Ajie creates a task via CLI (`raftlite task create`) -> defaults to doing & posts inline message
    const createOut: string[] = [];
    const createCode = await runAgentCli(
      ["task", "create", "--title", "优化复合索引", "--channel", "#backend"],
      cliEnv,
      {
        stdout: (l) => createOut.push(l),
        stderr: () => {},
        fetchImpl: fetchViaHono,
      },
    );
    expect(createCode).toBe(0);
    expect(createOut.join("\n")).toContain("task #1 created [doing]: 优化复合索引");

    // Ajie sends multiline update via stdin heredoc linked to task #1 and mentioning @xiaomei
    coordinator.wakes.length = 0;
    const sendOut: string[] = [];
    const sendCode = await runAgentCli(["send", "--channel", "#backend", "--task", "1"], cliEnv, {
      stdin: Object.assign(
        Readable.from(["已完成索引优化，请 @xiaomei 帮忙压测验证\n第二行详情\n"]),
        { isTTY: false },
      ),
      stdout: (l) => sendOut.push(l),
      stderr: () => {},
      fetchImpl: fetchViaHono,
    });
    expect(sendCode).toBe(0);
    expect(sendOut.join("\n")).toContain("sent [seq=");
    // Mentioning @xiaomei from agent (hops: 1) wakes xiaomei!
    expect(coordinator.wakes).toHaveLength(1);
    expect(coordinator.wakes[0]).toMatchObject({
      agentId: xiaomei.id,
      channelId: ch.id,
      triggerHops: 1,
    });

    // Another human message arrives, and ajie uses `--force` to send immediately
    store.insertMessage({
      channelId: ch.id,
      senderKind: "human",
      senderId: "me",
      content: "收到！",
      hops: 0,
    });
    const forceCode = await runAgentCli(
      ["send", "--force", "补充一下压测参数说明"],
      cliEnv,
      {
        stdout: () => {},
        stderr: () => {},
        fetchImpl: fetchViaHono,
      },
    );
    expect(forceCode).toBe(0);

    // Ajie updates task #1 to done via CLI (`raftlite task update 1 --status done`)
    const updateOut: string[] = [];
    const updateCode = await runAgentCli(
      ["task", "update", "1", "--channel", "#backend", "--status", "done"],
      cliEnv,
      {
        stdout: (l) => updateOut.push(l),
        stderr: () => {},
        fetchImpl: fetchViaHono,
      },
    );
    expect(updateCode).toBe(0);
    expect(updateOut.join("\n")).toContain("task #1 updated [done]: 优化复合索引");

    // Verify task logs recorded `status -> done` and `task:log` event was emitted
    const tasks = store.listTasks(ch.id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.status).toBe("done");
    const logs = store.listTaskLogs(tasks[0]!.id);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      agentId: ajie.id,
      stepKind: "note",
      detail: "status -> done",
    });
    expect(events.some((e) => e.type === "task:log")).toBe(true);

    // `raftlite read` shows `[linked task #1: 优化复合索引 (done)]`
    const finalReadOut: string[] = [];
    await runAgentCli(["read", "--channel", "#backend"], cliEnv, {
      stdout: (l) => finalReadOut.push(l),
      stderr: () => {},
      fetchImpl: fetchViaHono,
    });
    expect(finalReadOut.join("\n")).toContain("[linked task #1: 优化复合索引 (done)]");

    // `raftlite task list` lists task #1
    const listOut: string[] = [];
    const listCode = await runAgentCli(["task", "list", "--channel", "#backend"], cliEnv, {
      stdout: (l) => listOut.push(l),
      stderr: () => {},
      fetchImpl: fetchViaHono,
    });
    expect(listCode).toBe(0);
    expect(listOut.join("\n")).toContain("#1 [done] 优化复合索引 (assignee: @ajie)");

    // `raftlite --help` works without env vars
    const helpOut: string[] = [];
    const helpCode = await runAgentCli(["--help"], {}, { stdout: (l) => helpOut.push(l) });
    expect(helpCode).toBe(0);
    expect(helpOut.join("\n")).toContain("Usage:");
  });

  it("supports REST bootstrap, agent/task lifecycle, SSE events, and static SPA fallback", async () => {
    const staticDir = join(tempDir, "static");
    mkdirSync(join(staticDir, "assets"), { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Raft Lite</title>", "utf8");
    writeFileSync(join(staticDir, "assets", "app.js"), "console.log('raftlite');", "utf8");

    const fakeEngine = createFakeEngineHost();
    const fullApp = createApp({
      store,
      engineHost: fakeEngine.host,
      coordinator,
      eventBus,
      staticDir,
    });

    const ag = store.createAgent({ name: "阿杰", handle: "ajie", engine: "claude", workdir: tempDir });
    coordinator.setLiveState(ag.id, {
      status: "working",
      activityDetail: "$ pnpm test",
      lastError: null,
    });
    const ch = store.createChannel({ name: "general", agentIds: [ag.id] });

    // Bootstrap enriches live state
    const bootRes = await fullApp.request("/api/bootstrap");
    expect(bootRes.status).toBe(200);
    const boot = (await bootRes.json()) as {
      agents: { id: string; status: string; activityDetail: string | null }[];
      channels: { id: string }[];
      engines: { id: string }[];
    };
    expect(boot.agents[0]?.status).toBe("working");
    expect(boot.agents[0]?.activityDetail).toBe("$ pnpm test");
    expect(boot.channels).toHaveLength(1);
    expect(boot.engines).toHaveLength(2);

    // Refresh engines passes refresh=true
    await fullApp.request("/api/engines?refresh=1");
    expect(fakeEngine.refreshCalls).toContain(true);

    // Switching agent engine resets session
    store.updateAgentSession(ag.id, "sess_old_123");
    const patchAgRes = await fullApp.request(`/api/agents/${ag.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ engine: "codex" }),
    });
    expect(patchAgRes.status).toBe(200);
    expect(coordinator.resetCalls).toContain(ag.id);
    expect(store.getAgent(ag.id, false)?.sessionId).toBeNull();

    // Creating a human task wakes assignee & posts message
    coordinator.wakes.length = 0;
    const taskRes = await fullApp.request(`/api/channels/${ch.id}/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "重构日志模块", assigneeId: ag.id }),
    });
    expect(taskRes.status).toBe(201);
    expect(coordinator.wakes).toHaveLength(1);
    expect(coordinator.wakes[0]?.agentId).toBe(ag.id);

    // SSE stream emits live JSON event and cleans up on abort
    const abortController = new AbortController();
    const sseRes = await fullApp.request("/api/events", { signal: abortController.signal });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");

    const reader = sseRes.body!.getReader();
    eventBus.emit({ type: "channel:deleted", channelId: "ch_test" });
    const firstChunk = await reader.read();
    const decoded = new TextDecoder().decode(firstChunk.value);
    expect(decoded).toContain('"type":"channel:deleted"');
    abortController.abort();
    await reader.cancel().catch(() => {});

    // Static asset + SPA fallback
    const jsRes = await fullApp.request("/assets/app.js");
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("javascript");
    expect(await jsRes.text()).toContain("raftlite");

    const spaRes = await fullApp.request("/channels/general");
    expect(spaRes.status).toBe(200);
    expect(await spaRes.text()).toContain("<title>Raft Lite</title>");

    const unknownApiRes = await fullApp.request("/api/nonexistent");
    expect(unknownApiRes.status).toBe(404);
  });
});
