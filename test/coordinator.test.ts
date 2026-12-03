import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentCoordinator } from "../src/core/coordinator.ts";
import { RealtimeEventBus } from "../src/core/eventBus.ts";
import { RaftLiteStore } from "../src/db/store.ts";
import type {
  EngineHost,
  EngineSession,
  EngineSessionCallbacks,
  EngineSessionOpenOptions,
  RealtimeEvent,
} from "../src/shared/types.ts";

describe("AgentCoordinator", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("coalesces burst wakes, injects memory on fresh session, logs tool steps to active task, and persists sessionId", async () => {
    const home = mkdtempSync(join(tmpdir(), "raftlite-coord-"));
    tempDirs.push(home);

    const store = new RaftLiteStore(home);
    const bus = new RealtimeEventBus();
    const events: RealtimeEvent[] = [];
    bus.subscribe((ev) => events.push(ev));

    const agent = store.createAgent({
      name: "阿杰",
      handle: "ajie",
      engine: "codex",
      model: "gpt-5.4-codex",
      workdir: home,
      rolePrompt: "负责后端性能优化。",
    });
    const channel = store.createChannel({
      name: "search-v2",
      workdir: home,
      agentIds: [agent.id],
    });
    const task = store.createTask({
      channelId: channel.id,
      title: "优化 RRF 重排耗时",
      status: "doing",
      assigneeId: agent.id,
    });

    const m1 = store.insertMessage({
      channelId: channel.id,
      senderKind: "human",
      senderId: "me",
      content: "@ajie 第一条需求",
    });
    const m2 = store.insertMessage({
      channelId: channel.id,
      senderKind: "human",
      senderId: "me",
      content: "@ajie 补充压测要求",
    });

    const deliveredPrompts: string[] = [];
    let capturedEnv: Record<string, string> = {};
    let disposedCount = 0;

    const fakeHost: EngineHost = {
      async listEngines() {
        return [];
      },
      async listModels() {
        return [];
      },
      async openSession(
        options: EngineSessionOpenOptions,
        callbacks: EngineSessionCallbacks,
      ): Promise<EngineSession> {
        capturedEnv = options.env;
        callbacks.onSessionId?.("sess_12345");
        return {
          sessionId: "sess_12345",
          resumed: false,
          async deliver(prompt: string) {
            deliveredPrompts.push(prompt);
            // Simulate internal CLI read (should be filtered from task_logs) + real file edit + test bash
            callbacks.onActivity?.("tool", "bash", '$ raftlite read --channel "#search-v2"');
            callbacks.onActivity?.("tool", "edit", "src/search/rrf.ts");
            callbacks.onActivity?.("tool", "bash", "$ pnpm vitest run src/search");
            setTimeout(() => {
              callbacks.onTurnEnded?.({ kind: "completed" });
            }, 15);
            return { outcome: "prompted" };
          },
          async abort() {},
          async dispose() {
            disposedCount++;
          },
        };
      },
    };

    const coordinator = createAgentCoordinator({
      store,
      engineHost: fakeHost,
      eventBus: bus,
      serverUrl: () => "http://127.0.0.1:7420",
      cliEntryPath: join(home, "dummy-cli.js"),
      coalesceMs: 25,
    });

    // Enqueue 2 rapid wakes; should coalesce into 1 turn
    coordinator.enqueueWake({ agentId: agent.id, channelId: channel.id, triggerSeq: m1.seq, triggerHops: 0 });
    coordinator.enqueueWake({ agentId: agent.id, channelId: channel.id, triggerSeq: m2.seq, triggerHops: 0 });

    await new Promise((r) => setTimeout(r, 90));

    expect(deliveredPrompts).toHaveLength(1);
    expect(deliveredPrompts[0]).toContain('<memory-index file="MEMORY.md"');
    expect(deliveredPrompts[0]).toContain("有 2 条待你查看的新消息");
    expect(capturedEnv.RAFTLITE_URL).toBe("http://127.0.0.1:7420");
    expect(coordinator.resolveAgentToken(capturedEnv.RAFTLITE_TOKEN)?.agentId).toBe(agent.id);

    // Persisted sessionId
    expect(store.getAgent(agent.id)?.sessionId).toBe("sess_12345");

    // Task logs recorded real edit + bash, while filtering internal `raftlite read`
    const logs = store.listTaskLogs(task.id);
    expect(logs).toHaveLength(2);
    expect(logs[0]?.stepKind).toBe("edit");
    expect(logs[0]?.detail).toBe("src/search/rrf.ts");
    expect(logs[1]?.stepKind).toBe("bash");
    expect(logs[1]?.detail).toContain("pnpm vitest");

    // Reset session disposes and clears sessionId
    await coordinator.resetAgentSession(agent.id);
    expect(disposedCount).toBe(1);
    expect(store.getAgent(agent.id)?.sessionId).toBeNull();
    expect(coordinator.getAgentLiveState(agent.id).status).toBe("idle");

    await coordinator.shutdown();
    store.close();
  });
});
