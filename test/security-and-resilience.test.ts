import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RealtimeEventBus } from "../src/core/eventBus.ts";
import { computeWakeTargets } from "../src/core/router.ts";
import { LocalSecretStore } from "../src/core/secrets.ts";
import { validateSafeWorkdir } from "../src/core/workspace.ts";
import { RaftLiteStore } from "../src/db/store.ts";
import { createApp } from "../src/server/app.ts";
import type {
  ActiveAgentTokenContext,
  AgentCoordinator,
  AgentStatus,
  EngineHost,
  WakeRequest,
} from "../src/shared/types.ts";

class StubCoordinator implements AgentCoordinator {
  readonly wakes: WakeRequest[] = [];
  private readonly tokens = new Map<string, ActiveAgentTokenContext>();

  enqueueWake(req: WakeRequest): void {
    this.wakes.push(req);
  }
  register(token: string, ctx: ActiveAgentTokenContext): void {
    this.tokens.set(token, ctx);
  }
  resolveAgentToken(token: string): ActiveAgentTokenContext | null {
    return this.tokens.get(token) ?? null;
  }
  issueStaticAgentToken(agentId: string, triggerHops = 0): string {
    const t = `sk_agent_${agentId}`;
    this.tokens.set(t, { agentId, triggerHops });
    return t;
  }
  async stopAgentTurn(): Promise<boolean> {
    return true;
  }
  async resetAgentSession(): Promise<void> {}
  getAgentLiveState(_agentId: string): {
    status: AgentStatus;
    activityDetail: string | null;
    lastError: string | null;
  } {
    return { status: "idle", activityDetail: null, lastError: null };
  }
  async shutdown(): Promise<void> {}
}

const dummyEngineHost: EngineHost = {
  async listEngines() {
    return [
      {
        id: "dsh",
        name: "DeepSeek Harness",
        available: true,
        authenticated: true,
        models: [{ id: "deepseek-official/deepseek-flash", name: "DeepSeek Flash", isDefault: true }],
      },
    ];
  },
  async listModels() {
    return [{ id: "deepseek-official/deepseek-flash", name: "DeepSeek Flash", isDefault: true }];
  },
  async openSession() {
    throw new Error("Unused");
  },
};

describe("Zero-Trust Localhost Security, Self-Healing, Cross-Channel @Assistant & SSE Replay", () => {
  let tempDir: string;
  let projDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "raftlite-sec-"));
    projDir = join(tempDir, "workspace-proj");
    mkdirSync(projDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("blocks DNS rebinding, cross-site CSRF, wildcard CORS, agent token escalation, and internal credential workdirs", async () => {
    const store = new RaftLiteStore(tempDir);
    const secrets = new LocalSecretStore(tempDir);
    const uiSessionSecret = secrets.getOrCreateUiSessionSecret();
    const ownerToken = "sk_owner_top_secret_999";
    const coordinator = new StubCoordinator();
    const eventBus = new RealtimeEventBus();

    const staticDir = join(tempDir, "web");
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>raft-lite</title>", "utf8");

    const worker = store.createAgent({
      name: "阿杰",
      handle: "ajie",
      engine: "dsh",
      workdir: projDir,
    });
    const workerToken = coordinator.issueStaticAgentToken(worker.id);

    const app = createApp({
      store,
      engineHost: dummyEngineHost,
      coordinator,
      eventBus,
      staticDir,
      ownerToken,
      uiSessionSecret,
    });

    try {
      // 1. File permissions: DB and secrets.json are 0600, homeDir is 0700
      expect(statSync(tempDir).mode & 0o777).toBe(0o700);
      expect(statSync(join(tempDir, "raftlite.db")).mode & 0o777).toBe(0o600);
      expect(statSync(join(tempDir, "secrets.json")).mode & 0o777).toBe(0o600);

      // 2. DNS Rebinding (`Host: evil-rebind.com:7420`) -> 403
      const rebindRes = await app.request("http://evil-rebind.com:7420/api/bootstrap", {
        headers: { Host: "evil-rebind.com:7420" },
      });
      expect(rebindRes.status).toBe(403);

      // 3. Cross-site Fetch Metadata (`Sec-Fetch-Site: cross-site`) -> 403 & zero CORS header
      const crossSiteRes = await app.request("http://127.0.0.1:7420/api/bootstrap", {
        headers: {
          "Sec-Fetch-Site": "cross-site",
          Origin: "https://attacker.example.com",
        },
      });
      expect(crossSiteRes.status).toBe(403);
      expect(crossSiteRes.headers.get("access-control-allow-origin")).toBeNull();

      // 4. Worker Agent attempting to escalate privilege by calling `/api/agents` with its agent token -> 403
      const workerEscalation = await app.request("http://127.0.0.1:7420/api/agents/" + worker.id, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${workerToken}` },
      });
      expect(workerEscalation.status).toBe(403);
      expect(store.getAgent(worker.id, false)).not.toBeNull();

      // 5. Unauthenticated local curl to `/api/bootstrap` without cookie or ownerToken -> 401
      const unauthCurl = await app.request("http://127.0.0.1:7420/api/bootstrap");
      expect(unauthCurl.status).toBe(401);

      // 6. Browser loading `GET /` receives `HttpOnly; SameSite=Strict` cookie and security headers
      const indexRes = await app.request("http://127.0.0.1:7420/");
      expect(indexRes.status).toBe(200);
      expect(indexRes.headers.get("x-frame-options")).toBe("DENY");
      const setCookie = indexRes.headers.get("set-cookie") ?? "";
      expect(setCookie).toContain(`raftlite_ui=${uiSessionSecret}`);
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Strict");

      const cookiePair = `raftlite_ui=${uiSessionSecret}`;

      // 7. Browser mutating POST with cookie but WITHOUT `X-RaftLite-UI: 1` (e.g. form POST) -> 403
      const missingUiHeader = await app.request("http://127.0.0.1:7420/api/channels", {
        method: "POST",
        headers: {
          Cookie: cookiePair,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "csrf-test" }),
      });
      expect(missingUiHeader.status).toBe(403);

      // 8. Legitimate browser UI request with cookie + `X-RaftLite-UI: 1` -> 201!
      const validUiReq = await app.request("http://127.0.0.1:7420/api/channels", {
        method: "POST",
        headers: {
          Cookie: cookiePair,
          "X-RaftLite-UI": "1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "legit-team", workdir: projDir }),
      });
      expect(validUiReq.status).toBe(201);

      // 9. Host owner script with `Bearer ${ownerToken}` -> 200!
      const ownerReq = await app.request("http://127.0.0.1:7420/api/bootstrap", {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      expect(ownerReq.status).toBe(200);

      // 10. Internal credential store paths inside ~/.raftlite are blocked as workdirs
      expect(validateSafeWorkdir(join(tempDir, "secrets.json"), tempDir).ok).toBe(false);
      expect(validateSafeWorkdir(join(tempDir, "agent-tokens"), tempDir).ok).toBe(false);
      expect(validateSafeWorkdir(join(tempDir, "engine-homes", "dsh"), tempDir).ok).toBe(false);
      expect(validateSafeWorkdir(join(tempDir, "agents", "ajie"), tempDir).ok).toBe(true);
    } finally {
      store.close();
    }
  });

  it("self-heals zombie working statuses on restart, decouples cursors from membership, and summons @assistant across channels", () => {
    // 1. Create store, set agent to 'working', close abruptly, reopen -> self-heals to 'idle'
    const store1 = new RaftLiteStore(tempDir);
    const { assistant } = store1.setupAssistant({ name: "助手", engine: "dsh" });
    const ajie = store1.createAgent({
      name: "阿杰",
      handle: "ajie",
      engine: "dsh",
      workdir: projDir,
    });
    store1.updateAgentStatus(ajie.id, "working", null);
    expect(store1.getAgent(ajie.id, false)?.status).toBe("working");
    store1.close();

    const store2 = new RaftLiteStore(tempDir);
    try {
      expect(store2.getAgent(ajie.id, false)?.status).toBe("idle");

      // 2. Create #demo-team with ONLY @ajie (NOT @assistant)
      const ch = store2.createChannel({
        name: "demo-team",
        workdir: projDir,
        agentIds: [ajie.id],
      });

      // Plain human message wakes ONLY @ajie, NOT @assistant
      const m1 = store2.insertMessage({
        channelId: ch.id,
        senderKind: "human",
        senderId: "me",
        content: "先看下接口延迟问题",
      });
      const w1 = computeWakeTargets({ store: store2, channelId: ch.id, message: m1 });
      expect(w1.map((w) => w.agentId)).toEqual([ajie.id]);

      // Explicit `@助手` from @ajie (or human) in #demo-team summons @assistant on-demand!
      const m2 = store2.insertMessage({
        channelId: ch.id,
        senderKind: "agent",
        senderId: ajie.id,
        content: "@助手 需要再拉一位压测同学进来协助",
        hops: 1,
      });
      const w2 = computeWakeTargets({ store: store2, channelId: ch.id, message: m2 });
      expect(w2.map((w) => w.agentId)).toEqual([assistant.id]);

      // Reading/sending by @assistant advances cursor WITHOUT polluting #demo-team membership!
      store2.advanceAgentReadCursor(ch.id, assistant.id, m2.seq);
      expect(store2.getAgentReadCursor(ch.id, assistant.id)).toBe(m2.seq);
      expect(store2.isAgentInChannel(ch.id, assistant.id)).toBe(false);
      expect(store2.getChannel(ch.id)?.agentIds).toEqual([ajie.id]);

      // 3. openTaskCount tracks todo+doing accurately and Global Search finds tasks + messages
      const t1 = store2.createTask({
        channelId: ch.id,
        title: "排查接口延迟毛刺",
        status: "doing",
        assigneeId: ajie.id,
      });
      expect(store2.listChannels().find((c) => c.id === ch.id)?.openTaskCount).toBe(1);
      expect(store2.searchTasks({ query: "延迟毛刺" })).toHaveLength(1);
      expect(store2.searchTasks({ query: "#1" })).toHaveLength(1);

      store2.updateTask(t1.id, { status: "done" });
      expect(store2.listChannels().find((c) => c.id === ch.id)?.openTaskCount).toBe(0);
    } finally {
      store2.close();
    }
  });

  it("replays missed SSE events via Last-Event-ID and emits sync:required when ring buffer overflows", async () => {
    const store = new RaftLiteStore(tempDir);
    const coordinator = new StubCoordinator();
    const smallBus = new RealtimeEventBus(3); // tiny buffer of 3 events to test both replay and overflow
    const app = createApp({
      store,
      engineHost: dummyEngineHost,
      coordinator,
      eventBus: smallBus,
    });

    try {
      const id1 = smallBus.emit({ type: "channel:deleted", channelId: "ch_1" });
      const id2 = smallBus.emit({ type: "channel:deleted", channelId: "ch_2" });
      const id3 = smallBus.emit({ type: "channel:deleted", channelId: "ch_3" });
      expect([id1, id2, id3]).toEqual([1, 2, 3]);

      // Case A: Reconnect with Last-Event-ID: 1 -> replays events 2 and 3!
      const ac1 = new AbortController();
      const res1 = await app.request("http://127.0.0.1:7420/api/events", {
        headers: { "Last-Event-ID": "1" },
        signal: ac1.signal,
      });
      const reader1 = res1.body!.getReader();
      let text1 = "";
      while (!text1.includes("ch_3")) {
        const chunk = await reader1.read();
        if (chunk.done) break;
        text1 += new TextDecoder().decode(chunk.value);
      }
      expect(text1).toContain("id: 2");
      expect(text1).toContain("ch_2");
      expect(text1).toContain("id: 3");
      expect(text1).toContain("ch_3");
      expect(text1).not.toContain("ch_1");
      ac1.abort();
      await reader1.cancel().catch(() => {});

      // Case B: Emit 2 more events (ids 4 & 5 -> oldest buffered is now 3). Reconnect with Last-Event-ID: 1 -> sync:required!
      smallBus.emit({ type: "channel:deleted", channelId: "ch_4" });
      smallBus.emit({ type: "channel:deleted", channelId: "ch_5" });

      const ac2 = new AbortController();
      const res2 = await app.request("http://127.0.0.1:7420/api/events?since=1", {
        signal: ac2.signal,
      });
      const reader2 = res2.body!.getReader();
      const chunk2 = await reader2.read();
      const text2 = new TextDecoder().decode(chunk2.value);
      expect(text2).toContain('"type":"sync:required"');
      ac2.abort();
      await reader2.cancel().catch(() => {});
    } finally {
      store.close();
    }
  });
});
