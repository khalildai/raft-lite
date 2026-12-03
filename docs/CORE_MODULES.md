# Raft Lite 核心模块说明（As-Built）

> 本文按**当前工作区代码**逐模块核对整理，面向接手后端、准备改动的工程师。
> `docs/ARCHITECTURE.md` 是最初的设计书，部分命名与机制已被实现演进取代；两者的差异集中列在第 8 节，阅读时以本文为准。
>
> 核对基线：`src/` 共 12 个 TS 文件、约 7,190 行；`pnpm test`（Vitest，3 个测试文件 / 8 个用例）通过。

---

## 1. 一句话总览

单进程 Node.js 24 应用：**Hono HTTP + SSE** 提供服务，**`node:sqlite`** 单文件持久化，**`@botiverse/oar`** 统一托管本机各家 Agent CLI，同一个 `raftlite` 可执行入口既启动守护进程、又是人类管理工具、也是 Agent 子进程唯一的对外发言通道。

```
web/ (React 19 + Vite)  ──HTTP /api/* + SSE /api/events──┐
                                                         ▼
                                   src/server/app.ts（双面 API + RBAC + SSE + SPA）
                                     │            │              │
                     core/router.ts  │            │ db/store.ts  │ core/eventBus.ts
                   （谁被唤醒）      │            │（唯一读写口）│（进程内广播）
                                     ▼            ▼              ▼
                          core/coordinator.ts ── engine/oarHost.ts ── @botiverse/oar ── 本地引擎 CLI
                          （单 Agent 串行回合）   （探测 / 会话 / 事件归一）
                                     ▲
                    src/cli/main.ts ─┴─ src/cli/agentCli.ts（纯 HTTP 客户端，Agent 子进程调用）
```

依赖方向是单向的：`cli` / `server` 依赖 `core`、`db`、`engine`、`shared`；`core`、`db`、`engine` 不反向 import `server`；**`agentCli.ts` 不 import `store.ts`**，Agent 的一切读写都必须经过 `/agent-api/*`，保证权限与游标逻辑只有一份。

横切支撑：`core/workspace.ts`（本地目录布局与路径安全）、`core/secrets.ts`（本机密钥）、`core/agentGuide.ts`（系统提示词与 CLI 手册）、`shared/types.ts`（全链路契约）。

---

## 2. 模块清单

| 文件 | 约行数 | 层 | 职责 | 关键导出 |
| --- | ---: | --- | --- | --- |
| `src/shared/types.ts` | 237 | 契约 | Store / Engine / Coordinator / REST / SSE 的公共类型与 `MAX_AGENT_HOPS` | 全部 `*Record`、`EngineHost`、`AgentCoordinator`、`RealtimeEvent` |
| `src/db/store.ts` | 940 | 持久化 | 内嵌 Schema 与迁移、6 张业务表 + FTS5、游标、任务编号事务、检索 | `RaftLiteStore` |
| `src/core/router.ts` | 114 | 编排 | `@handle` / `@中文名` 解析、唤醒目标计算、hops 熔断 | `computeWakeTargets` |
| `src/core/coordinator.ts` | 431 | 编排 | 单 Agent 串行回合、唤醒合并、运行中插话、看门狗、会话与 Token | `createAgentCoordinator` |
| `src/core/agentGuide.ts` | 163 | 编排 | 主助手 / 成员两套系统提示词、唤醒提示、`raftlite manual` 内容 | `buildAgentSystemPrompt`、`buildWakePrompt`、`renderCliManual` |
| `src/core/workspace.ts` | 295 | 支撑 | `~/.raftlite` 布局、路径安全校验、ROLE/MEMORY 初始化、CLI 包装器 | `validateSafeWorkdir`、`writeAgentCliWrapper`、`readRuntimeInfo` |
| `src/core/secrets.ts` | 88 | 支撑 | 本机引擎 API Key 存储（0600）与环境变量构造 | `LocalSecretStore`、`ENGINE_API_KEY_ENV` |
| `src/core/eventBus.ts` | 24 | 支撑 | 进程内事件总线，供 SSE 订阅 | `RealtimeEventBus` |
| `src/engine/oarHost.ts` | 575 | 引擎 | 本机引擎探测 / 认证判定 / 模型列表 / 会话续接 / 事件归一 | `createOarEngineHost`、`classifyToolStep` |
| `src/server/app.ts` | 2134 | 接口 | `/api/*`（UI）与 `/agent-api/*`（Agent / 本机管理员）双面路由、三层 RBAC、HELD 闸门、SSE、静态资源 | `createApp` |
| `src/cli/main.ts` | 227 | 入口 | 同构分流：`start` 起服务，其余交给 AI-Native CLI | — |
| `src/cli/agentCli.ts` | 1962 | 入口 | 7 域命令的 HTTP 客户端、凭证自动发现、`--json`、错误与退出码 | `runAgentCli` |

---

## 3. 逐模块详解

### 3.1 `shared/types.ts` — 契约中心

- 领域记录：`AgentRecord` / `ChannelRecord` / `MessageRecord` / `TaskRecord` / `TaskLogRecord` / `SearchHit`。
- 引擎契约：`EngineHost.openSession()` 返回 `EngineSession`，投递结果收敛为 `prompted | steered | queued | rejected`。
- 编排契约：`AgentCoordinator` 暴露 `enqueueWake` / `resolveAgentToken` / `stopAgentTurn` / `resetAgentSession` / `getAgentLiveState`。
- 实时事件：`RealtimeEvent` 8 种联合类型，前端 `web/src/api.ts` 只监听这 8 种。
- **改动提示**：这里改一个字段，`store` 的 hydrate、`app` 的响应、`agentCli` 的格式化、前端类型四处都要同步。

### 3.2 `db/store.ts` — 唯一持久化入口

**建库方式**：构造函数内 `db.exec(SCHEMA_SQL)`，随后 `runMigrations()`。不再有独立的 `schema.sql` 文件。

**数据模型**（6 张业务表 + 1 张 FTS5 虚拟表）：

| 表 | 要点 |
| --- | --- |
| `agents` | `handle` 唯一；`is_assistant` 至多一个为 1；`session_id` 持久化引擎会话；`status` + `last_error` |
| `channels` | `name` 唯一；`is_direct` 标记 `#assistant` 直聊；`task_seq` 频道内任务号计数器 |
| `channel_agents` | 复合主键 `(channel_id, agent_id)`，`last_read_seq` 即每个 Agent 的已读游标 |
| `tasks` | `UNIQUE(channel_id, number)`；`status` 受 CHECK 约束为三态；`source_seq` 指回触发消息 |
| `messages` | `seq INTEGER PRIMARY KEY AUTOINCREMENT`，全局自增，是所有增量同步的基准 |
| `task_logs` | 任务执行轨迹，`step_kind ∈ read/edit/bash/tool/note` |
| `messages_fts` | FTS5 `tokenize='trigram'` + `content='messages'` 外部内容表，由 3 个触发器同步 |

**关键不变量：**

1. **消息与游标**：`insertMessage()` 在发送者是 Agent 时自动把该 Agent 的游标推进到自己这条消息（避免把自己吵醒）；`getUnseenMessagesForAgent()` 查询 `seq > cursor` 且排除自己发的消息。
2. **读即已读**：`/agent-api/read` 返回一页后，把游标推进到该页最后一条 `seq`；无消息时推进到频道最新 `seq`。
3. **进群初始游标**：`setChannelAgents()` 先读旧游标表，删光后重插——老成员游标保留，**新成员从频道当前最新 seq 起算**，不会一进群就被历史消息轰炸。
4. **任务编号原子性**：`createTask()` 用 `BEGIN IMMEDIATE` 包住「`channels.task_seq += 1` → 读回 → 插入 tasks」，失败 `ROLLBACK`；`number` 因此无并发空洞。
5. **检索降级**：`searchMessages()` 在关键词长度 ≥ 3 时走 FTS5 `MATCH`（trigram 分词要求），否则或 FTS 无结果时回退 `LIKE`；返回带 `snippet` 的 `SearchHit`。
6. **迁移兼容**：老库自动补 `is_assistant` / `last_error` / `is_direct` 列；若已有消息但 FTS 为空，执行 `'rebuild'` 回填。

**注意**：`node:sqlite` 是同步 API。事务块内不要 `await`，否则会长时间持有写锁。

### 3.3 `core/router.ts` — 谁被唤醒

`findMentionedMembers()`：

- 同时支持 ASCII handle（`@ajie`，大小写不敏感）与中文显示名（`@阿杰`，含「请@阿杰看看」这类无空格中文）。
- 取**最长匹配**，并做边界判定：`@ajie` 不会误命中 `@ajie-2` / `@阿杰2`。
- 跳过 email 形态（`dev@ajie.com`）。

`computeWakeTargets()` 的完整规则（顺序即优先级）：

| 条件 | 结果 |
| --- | --- |
| `senderKind === "system"` | 不唤醒 |
| 人类消息以 `/note` 开头 | 不唤醒（静默备注） |
| Agent 消息且 `hops >= MAX_AGENT_HOPS(4)` | 熔断，不唤醒 |
| 有显式 `@` | 只唤醒被点名的成员（永远排除发送者自己） |
| 人类消息、无 `@` | 广播给频道全体成员 |
| Agent 消息、无 `@` | **不唤醒任何人**（从根上阻断 Agent 互聊） |

输出 `WakeRequest { agentId, channelId, triggerSeq, triggerHops }`。

### 3.4 `core/coordinator.ts` — 单 Agent 串行回合

每个 Agent 一个内存 `slot`：`session`、`sessionKey`、`status`、`activityDetail`、`lastError`、`pendingByChannel`、`coalesceTimer`、`watchdogTimer`、专属 `token`。

**调度流程：**

1. `enqueueWake()` 按频道合并待办，记录 `maxSeq` / `maxHops` / `count`。
2. 350ms（`coalesceMs`）合并窗口结束后 `flushNextWake()`；同一 Agent 永远只有一个回合在跑。
3. **回合中又来消息**：若来自当前活跃频道，直接 `session.deliver()` 一条「实时补充通知」让引擎插话（steer），并清掉该频道 pending；其他频道只排队，等本回合结束再处理。
4. 无未读消息则直接跳过该频道，避免空转唤醒。
5. 开新会话时注入 `ROLE.md` + 内置协作指南作为 system prompt，并且**只有全新会话**才附带 `MEMORY.md` 摘要（续接会话不重复注入）。
6. 工作目录取 `channel.workdir || agent.workdir`，不存在则尝试 `mkdir`，仍失败则退回 Agent 私有目录。
7. 会话复用键为 `engine::model::cwd`，任一变化即 `dispose()` 重建。
8. 每回合 10 分钟看门狗（`turnTimeoutMs`），超时 `abort()` 并置 `error`。
9. `onTurnEnded`：`failed` → `error`；否则若 pending 为空 → `idle`；最后继续 `flushNextWake()` 处理下一个频道。

**Token 模型**：每个 slot 一个随机 `sk_agent_*`，`tokens` 映射到 `{ agentId, defaultChannelId, triggerHops }`。`issueStaticAgentToken()` 供测试/静态注入。Token 只存在内存，**进程重启即失效**，Agent 下次被唤醒会重新签发。

**执行轨迹**：引擎 `tool` 事件若命中当前频道的 `doing` 任务，就写入 `task_logs` 并广播。`isInternalCliStep()` 会过滤掉 `raftlite read/send/task/...` 这类内部 CLI 调用，避免把「Agent 自己发消息」当成代码步骤刷进侧栏。`thinking` 事件按 1.5s 节流成「思考中…」。

**停止语义**：`stopAgentTurn()` 只中止当前回合并清空 pending，**保留** `sessionId` 与 `MEMORY.md`；`resetAgentSession()` 才会清空 `sessionId`。

### 3.5 `core/agentGuide.ts` — 提示词与自省手册

- `buildAgentSystemPrompt()`：`isAssistant` 为真时输出「全局主助手手册」（engine/agent/channel 管理权限、建人先看引擎、删除需确认等），否则输出「团队成员协作指南」（普通输出不会发给任何人、先 read 再动手、非职责消息保持安静）。
- `buildWakePrompt()`：全新会话先包一段 `<memory-index>`，再给「N 条新消息，请先 read」的指令。
- `renderCliManual()`：`overview/engine/agent/channel/task/message/search` 七章的**唯一来源**，CLI 的 `manual` 与系统提示词共用。**新增 CLI 命令时这里必须同步，否则 Agent 不知道新命令存在。**

### 3.6 `core/workspace.ts` — 本地布局与安全边界

- `resolveHomeDir()`：`--home` > `RAFTLITE_HOME` > `~/.raftlite`；`expandPath()` 支持 `~`。
- `validateSafeWorkdir()`：拦截 `/`、`/System`、`/Library`、`/etc`、`/usr`、`/bin`、`/sbin`、`/var/root`，以及 `~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.kube`、`gcloud`、`Library/Keychains`。所有 Agent / Channel 的 `workdir` 入口（UI 与 CLI）都调用它。
- `normalizeHandle()` / `normalizeChannelName()`：统一小写、去 `@` / `#`、非法字符转 `-`；空则回退带时间戳的默认名。
- `ensureAgentFiles()`：初始化 `agents/<handle>/{ROLE.md, MEMORY.md, notes/}`；`ROLE.md` 仅在不存在时写默认模板，避免覆盖人工编辑。
- `writeRuntimeInfo()`：`runtime.json`（0600）存 `url` / `ownerToken` / `pid` / `startedAt`，是本机人类 CLI 的发现依据。
- **CLI 双保险**：
  - 全局 `~/.raftlite/bin/raftlite` 包装器；
  - 每个 Agent 再生成 `~/.raftlite/agent-bin/<agentId>/raftlite` + `~/.raftlite/agent-tokens/<agentId>.json`（0600），包装器设置 `RAFTLITE_AGENT_AUTH_FILE`。
  - 目的：某些引擎（如 dsh）会剥离自定义 `RAFTLITE_*` 环境变量，此时 CLI 仍能靠 auth 文件严格以该 Agent 身份鉴权，**绝不回退到 runtime.json 的 owner token**。

### 3.7 `core/secrets.ts`

- `ENGINE_API_KEY_ENV`：`dsh→DEEPSEEK_API_KEY`、`claude→ANTHROPIC_API_KEY`、`codex/opencode→OPENAI_API_KEY` 等。
- `LocalSecretStore` 读写 `~/.raftlite/secrets.json`（0600）；`buildEngineEnv()` 生成注入子进程的环境变量。
- `dsh` 额外设置独立 `DSH_HOME=~/.raftlite/engine-homes/dsh`，防止旧的 `~/.dsh/.credentials.yaml` 覆盖刚配置的 Key。
- 密钥只在本机文件与子进程环境中出现，**不会出现在任何 HTTP 响应里**。

### 3.8 `core/eventBus.ts`

极简 `Set<listener>` 广播，`emit()` 对单个监听器异常做隔离。`server/app.ts` 的 `/api/events` 订阅它并用 SSE 推给前端；没有任何持久化或重放能力。

### 3.9 `engine/oarHost.ts` — 引擎宿主适配层

- **探测**：`defaultRuntimes` 注册表按 `PRIORITY_ORDER`（dsh → claude → codex → kimi → opencode → qwen → …）排序；`installation()` 6s 超时、认证 4.5s、模型 8s，任一超时降级不阻塞；`lastExecutable` 缓存已找到的可执行文件，防止偶发探测失败导致「引擎消失」。
- **环境**：首次调用 `userShellEnvironment()` 抓登录 Shell 的 PATH（4s 超时），并前置到 `process.env.PATH`，确保能找到 Homebrew / `~/.local/bin` 下的 CLI；打开会话时再叠加 `secrets` 与该 Agent 的 `RAFTLITE_*`。
- **认证判定**：配置了本机 Key → 已认证；否则看 `authStatus`（`logged_in` / `logged_out`）；再否则看模型列表是否非空。结果按「可用 + 已认证」排序。
- **会话兼容**：读取 `refusedSessionOptions`，若引擎不支持 `appendSystemPrompt` / `env` 就降级；不支持 env 时把 `RAFTLITE_*` 前缀拼成 `inlineEnvFallbackNote` 写进提示词。`resume` 失败且属于 `SessionNotFoundError` / `ResumeCwdError` / 不支持选项时，自动改用新会话。
- **事件归一**：把各引擎的 `turn_started` / `tool_call_started` / `tool_call_input` / `tool_call_ended` / `turn_ended` / `exited` 统一成回调；`classifyToolStep()` 将工具名与入参压缩成 `read/edit/bash/tool` 的一行中文轨迹（如 `$ pnpm vitest`、`src/db/store.ts`）。
- **首条投递补丁**：当引擎拒绝 `appendSystemPrompt` 时，把完整指南拼在第一次 `deliver()` 的 prompt 前面，之后清空。

### 3.10 `server/app.ts` — 双面 API

**两个面：**

| 面 | 使用者 | 鉴权 |
| --- | --- | --- |
| `/api/*` | 本机 Web UI | 无 Bearer 校验，依赖默认只监听 `127.0.0.1` |
| `/agent-api/*` | Agent 子进程 CLI、本机管理员 | `Authorization: Bearer <token>` |

**三层身份（`Principal`）**：

1. `owner`：token 等于启动时随机生成的 `ownerToken`（写在 `runtime.json`）。可跨频道访问，可执行删除。
2. `assistant`：`is_assistant = 1` 的 Agent。可用 `engine / agent / channel` 管理命令，但**删除类操作返回 403 + `CONFIRM_REQUIRED`**。
3. `worker`：普通成员 Agent。只能看到自己加入的频道与同频道队友；访问其他频道返回 403 并附「你当前所属频道」提示。

关键逻辑：

- **单主助手**：`setupAssistant()` 复用或创建唯一助手并确保 `#assistant` 直聊频道存在；`createAgent({isAssistant:true})` 会先把其他 Agent 的 `is_assistant` 清零。
- **HELD 新鲜度闸门**：Agent 发送前若存在未读消息，返回 **409 + `{ held, unseenCount, unseen, hint }`**，CLI 打印 `[HELD]` 并以退出码 **2** 结束；`--force` / `force:true` 可绕过。
- **hops 计算**：主助手跨频道发言记为 `1`（新话题重新计数），其余情况 `ctx.triggerHops + 1`；写入后交给 `computeWakeTargets` 继续判定。
- **非成员发言的清理**：Agent 向未加入的频道发言时，`insertMessage()` 会临时插入游标行，随后 `setChannelAgents(ch.id, prevAgentIds)` 恢复原成员表，避免「发一次言就被拉进群」。
- **任务**：创建时自动在频道插入一条内联任务消息（`task_id` 关联）；Agent 侧 `PATCH /agent-api/tasks/:numOrId` 更新状态会追加一条 `note` 类型的 `task_logs`（人类 UI 的 `/api` PATCH 不写日志）。
- **实时**：所有写操作后 `eventBus.emit()`；`GET /api/events` 用 `streamSSE` 推送，15s 一次 keepalive 注释帧。
- **静态资源**：SPA fallback + `resolve()` 前缀校验，阻止 `../` 目录穿越；MIME 表白名单。

### 3.11 `cli/main.ts` — 同构入口

- 分流规则：首个非 flag 参数命中 `CLI_SUBCOMMANDS`（overview/engine/agent/channel/task/read/send/search/manual…）→ 走 `agentCli`；`start` / `serve` / 无参数 / 仅启动 flag → 起守护进程；`RAFTLITE_TOKEN` 存在且无命令 → 当作 Agent 侧调用。
- 启动顺序：`RaftLiteStore` → `RealtimeEventBus` → `createOarEngineHost` → 随机 `ownerToken` → `createAgentCoordinator` → `createApp` → `serve`。
- 监听回调里写 `runtime.json`、打印地址、可选开浏览器、后台预热引擎探测。
- `SIGINT` / `SIGTERM` 优雅关闭（coordinator → server → store）；`--stop-on-stdin-close` 供上层进程托管时使用。

### 3.12 `cli/agentCli.ts` — Agent / 人类共用的 HTTP 客户端

- **零数据库依赖**，全部经 `/agent-api/*`。
- **凭证发现优先级**（顺序很重要）：
  1. `RAFTLITE_URL` + `RAFTLITE_TOKEN`；
  2. `RAFTLITE_AGENT_AUTH_FILE` 指向的 per-Agent 文件（**存在即只信它，不回退 owner**）；
  3. `~/.raftlite/runtime.json`（本机人类终端）。
- 7 域命令 + `--json`；统一 `reportApiError()` 输出 `error` 与 `hint` 两行。
- `send` 特判 409：打印 `[HELD]` 与未读消息列表到 stderr，**返回 2**；其余错误返回 1。
- `manual` / `--help` 为离线命令，不需要服务在跑。

---

## 4. 端到端闭环（一次唤醒到底发生了什么）

```text
① 人类在 UI 发「@阿杰 优化重排」→ POST /api/channels/:id/messages
② store.insertMessage(human, hops=0) + SSE 广播
③ router.computeWakeTargets → 只命中 @阿杰 → coordinator.enqueueWake
④ 350ms 合并窗口后 flushNextWake：取未读、签发 per-Agent token、写 CLI 包装器
⑤ 首次则 openSession(engine, cwd=channel.workdir, resume=sessionId, ROLE+Guide)
   并把 MEMORY.md 注入唤醒提示
⑥ 引擎子进程执行 `raftlite read --channel "#demo-team"`
   → /agent-api/read 返回最近 20 条并推进该 Agent 游标
⑦ Agent 改代码 / 跑测试：OAR 工具事件 → coordinator 写入进行中任务的 task_logs → SSE 推右侧侧栏
⑧ `raftlite task update 1 --status doing` → /agent-api/tasks/1 → 广播
⑨ `raftlite send ...` → /agent-api/send
   → 若期间有新消息且未读：409 HELD，退出码 2，Agent 需先 read 或 --force
   → 否则落库、计算 hops、再次 computeWakeTargets 决定是否唤醒下一位
⑩ turn_ended → 持久化 sessionId → pending 空则 idle
```

超过 4 跳的 Agent 接力会被 `MAX_AGENT_HOPS` 熔断，不会无限互聊。

---

## 5. 不变量与安全护栏（改动前先对照）

| # | 约束 | 落点 |
| --- | --- | --- |
| 1 | Agent 的普通模型输出不会进群，只有 `raftlite send` 会 | `agentGuide` + `agentCli` |
| 2 | 单 Agent 同时只有一个回合，消息按频道合并 | `coordinator.flushNextWake` |
| 3 | Agent 无 `@` 不唤醒任何人；≥4 跳熔断 | `router.computeWakeTargets` |
| 4 | 发送前必须读过新消息（HELD） | `app.ts /agent-api/send` + `agentCli` 退出码 2 |
| 5 | worker 不能做引擎/成员/频道管理，不能跨频道 | `requireControlScope`、`canAccessChannel` |
| 6 | 删除 Agent / 频道只能 owner + `--yes` | `app.ts` DELETE 分支 |
| 7 | workdir 不得是系统根或密钥目录 | `validateSafeWorkdir`（UI + CLI 双入口） |
| 8 | Agent CLI 鉴权不得回退为 owner token | `writeAgentCliWrapper` + `agentCli` 发现顺序 |
| 9 | 密钥不出本机、不进 HTTP 响应 | `secrets.ts` + `oarHost` |
| 10 | 所有实时变更必须 `eventBus.emit`，否则 UI 不刷新 | `app.ts` 每个写路由 |
| 11 | 新成员进群不被历史消息唤醒 | `setChannelAgents` 初始游标 |
| 12 | 引擎事件异常不得让回合永久卡死（10min 看门狗） | `coordinator` |

---

## 6. 常见改动的落点

| 想改什么 | 需要动的地方 |
| --- | --- |
| 新增一个 CLI 子命令 | `agentCli.ts` handler + `main.ts` 的 `CLI_SUBCOMMANDS` + `agentGuide.ts` 的 `MANUAL_SECTIONS` + 对应 `/agent-api/*` 路由 + 测试 |
| 新增实时事件类型 | `types.ts` 的 `RealtimeEvent` + `app.ts` emit + `web/src/api.ts` 的 `KNOWN_SSE_TYPES` |
| 新增表 / 字段 | `store.ts` 的 `SCHEMA_SQL` + `runMigrations()` + 对应 `hydrate*()` + `types.ts` |
| 支持新引擎 | `oarHost.ts` 的 `PRIORITY_ORDER`；如需 Key 再补 `secrets.ts` 的 `ENGINE_API_KEY_ENV` |
| 调唤醒策略 | `router.ts`（谁被唤醒）+ `coordinator.ts` 的 `coalesceMs` / `turnTimeoutMs` |
| 改任务流程 | `store.createTask/updateTask` + `app.ts` 任务路由 + `coordinator` 的轨迹写入 |

---

## 7. 测试与验证

```bash
pnpm test        # Vitest：4 个文件 / 11 个用例
pnpm typecheck   # 前后端严格类型检查（含 web/tsconfig.json）
pnpm build       # 前端静态资源 (gzip ~93KB) + CLI 产物
```

| 测试文件 | 覆盖点 |
| --- | --- |
| `test/server.test.ts` | `@handle` / `@中文名` / `/note` / 广播 / hops≥4 熔断；HELD 409 与 `--force`；CLI read/send/task 端到端；REST + SSE + SPA fallback |
| `test/ai-native-cli.test.ts` | 离线 `manual`/`--help`、runtime.json 发现、7 域命令、三层 RBAC、`validateSafeWorkdir`、per-Agent auth 文件鉴权 |
| `test/coordinator.test.ts` | 唤醒合并、fresh session 注入 MEMORY、工具步骤写 task_logs、sessionId 持久化 |
| `test/security-and-resilience.test.ts` | DNS Rebinding / 跨站 CSRF / Agent 越权访问 `/api/*` 拦截；`0700`/`0600` 权限与内部目录保护；崩溃后僵尸 `working` 自愈；游标与成员解耦及全频道 `@助手` 按需召唤；SSE `Last-Event-ID` 断点续传与溢出 `sync:required` |

最小手工冒烟：`raftlite start --no-open --home /tmp/raftlite-smoke` → `raftlite doctor` → `raftlite overview` → `raftlite stop`。

---

## 8. 与 `docs/ARCHITECTURE.md` 的差异（文档漂移）

`ARCHITECTURE.md` 记录的是 V1 设计意图，以下机制已随实现演进改变，**以本文与代码为准**：

| 设计书 | 当前实现 |
| --- | --- |
| WebSocket `/ws` | HTTP **SSE** `/api/events`（`streamSSE`，15s keepalive） |
| `core/agentQueue.ts` | `core/coordinator.ts`（单 Agent 串行回合 + steer + 看门狗） |
| `server/humanApi.ts` + `server/agentApi.ts` | 合并为单文件 `server/app.ts` 双面路由 |
| `db/schema.sql` | Schema 内嵌在 `store.ts` 的 `SCHEMA_SQL`，另加 `runMigrations()` |
| 4 条 CLI 命令 | 7 域 AI-Native CLI（overview/engine/agent/channel/task/message/search），全部支持 `--json` |
| 子进程仅靠 `RAFTLITE_TOKEN` | 增加 per-Agent 包装器 + `0600` auth 文件，防引擎剥离环境变量 |
| 无鉴权模型 | owner / assistant / worker 三层 RBAC |
| 消息表纯文本 | `messages_fts`（FTS5 trigram）+ 3 个同步触发器，`LIKE` 兜底 |
| 设计约 2,500 行 | 实际约 7,190 行（增量主要来自 AI-Native CLI、RBAC、检索与安全护栏） |
| 唤醒规则只写「@点名 / hops」 | 明确「Agent 无 @ 不唤醒」「`/note` 静默」「`@中文名`」「最长匹配边界」 |

> 本次任务只新增本文档，未改动 `ARCHITECTURE.md`；是否把设计书回写为 as-built，建议由文档负责人决定。

---

## 9. 可靠性与零信任防线内建能力

- **SSE 断点自动回放 (`Last-Event-ID` / `?since=`)**：`RealtimeEventBus` 维护递增序号环形缓冲（256 条），短时断网重连精准补发遗漏事件；超出窗口或服务重启时自动下发 `sync:required` 触发前端静默全量对齐。
- **零信任本机 `/api/*` 防护**：移除通配 CORS，内置回环 `Host` 白名单（阻断 DNS Rebinding）、`Sec-Fetch-Site` / `Origin` 同源校验、`HttpOnly; SameSite=Strict` 会话 Cookie + `X-RaftLite-UI: 1` 写操作预检头，并硬性禁止 `sk_agent_*` 令牌访问 `/api/*`。
- **游标与成员物理分离 (`agent_cursors` vs `channel_agents`)**：全局主助手 (`@assistant` / `@助手`) 可在任意频道通过显式 `@` 按需召唤，读写推进独立游标而不污染项目频道成员列表。
- **启动自愈与批量查询**：服务启动自动将异常中断遗留的 `working` 状态重置为 `idle`；`listChannels` 与 `listMessages` 采用批量预取消除 N+1 查询；`raftlite start` 支持单实例存活探测幂等防撞，配合 `raftlite stop` / `raftlite doctor` 形成完整本地运维闭环。
