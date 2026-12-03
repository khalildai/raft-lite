# Raft Lite V1 — 整体系统架构与极简界面设计书

> **核心目标**：用最薄的一层本地代码，在 `@botiverse/oar`（Apache-2.0）之上构建一个 **100% 本地运行、零云端依赖、纯黑白灰极简风格** 的 AI-Native 多 Agent 频道协作与任务跟踪软件。（最新实现细节详见 [CORE_MODULES.md](./CORE_MODULES.md)）

---

## 一、 整体系统架构

### 1.1 四层单进程架构全景图

![Raft Lite V1 整体系统架构图](./images/arch_01_overview.png)

架构上彻底抛弃多租户 SaaS 的重组件（无需 Docker、Postgres、Redis、消息队列），**一个本地 Node.js 24 进程即包含全部后端能力**：

1. **L1 · 极简表现层（Web UI / 轻量桌面壳）**
   - 前端采用 `React 19 + Vite + Tailwind CSS`，严格遵循黑白灰单色设计体系（无彩色徽章、无 Emoji）。
   - 通过 `HTTP REST (/api/*)` 执行增删改查，通过单条 `WebSocket (/ws)` 接收新消息、Agent 实时执行状态与任务变更。
   - 开发期直接浏览器打开 `127.0.0.1:7420`，发布期可包一层轻量原生 WebView 壳（Tauri 或 Go WebView，安装包约 40–50MB）。
2. **L2 · 协作编排层（Collaboration Hub）**
   - **Message Router（消息路由）**：解析消息中的 `@handle` 点名；人类消息 `hops = 0`，Agent 消息继承触发源 `hops + 1`，当 `hops >= 4` 时自动停止继续唤醒其他 Agent，从根源阻断 Agent 死循环互聊。
   - **Agent Turn Queue（单 Agent 串行队列）**：每个 Agent 拥有独立的内存串行队列。1 秒内连续到达的多条消息自动合并为一次唤醒；Agent 空闲时拉起回合，忙碌时调用 OAR 的 `steer`（运行中插话）或排队等待。
   - **Task Tracker（轻量任务管理）**：收敛为 `todo（待办）→ doing（进行中）→ done（已完成）` 三态，支持消息流内嵌展示与右侧执行记录归档。
3. **L3 · 统一引擎宿主与 CLI 行动网关（OAR Host + CLI Bridge）**
   - **`@botiverse/oar` 引擎宿主**：启动时提取用户登录 Shell 环境变量（确保能找到 Homebrew / `~/.local/bin` 下的 CLI 及密钥），调用 `defaultRuntimes` 自动探测本机已安装的 Claude Code、Codex、Kimi Code、OpenCode、Cursor、DeepSeek 等 14+ 种引擎，统一管理 `sessionId` 会话续接与事件折叠。
   - **同构 `raftlite` CLI 网关**：子进程启动时，在 `PATH` 最前面注入临时包装目录并附带进程级 `RAFTLITE_TOKEN`。**Agent 模型的普通输出文本不会发往群聊**，唯有显式执行 `raftlite send / task` 命令才会真正写入频道。
4. **L4 · 本地持久化层（`~/.raftlite/`）**
   - **结构化状态**：使用 Node 24 内置 `node:sqlite`（开启 WAL 模式），单文件 `raftlite.db`，零 C++ 原生编译依赖。
   - **透明文件资产**：每个 Agent 对应 `~/.raftlite/agents/<handle>/`，存放人类编写的 `ROLE.md` 与 Agent 自己维护的 `MEMORY.md`，随时可直接用编辑器打开查看或纳入 Git。

---

### 1.2 多 Agent 协作与任务执行闭环（数据流与时序）

![6 步核心运行数据闭环](./images/arch_02_dataflow.png)

```mermaid
sequenceDiagram
  autonumber
  actor U as 人类 (Web UI)
  participant H as Hub (Router + SQLite)
  participant Q as AgentQueue (@ajie)
  participant O as OarHost (@botiverse/oar)
  participant P as 本地引擎子进程 (Codex/Claude)

  U->>H: POST /api/channels/search-v2/messages ("@ajie 优化重排耗时")
  H->>H: 写入 messages(seq=42, hops=0) + WS 广播上屏
  H->>Q: enqueue(agent="ajie", triggerSeq=42)
  Q->>O: ensureSession(cwd=channel.workdir, resume=sessionId, appendSystemPrompt=ROLE+Guide)
  O->>P: session.deliver("[#search-v2 有新消息 seq=42，请按需读取处理]")
  P->>H: Shell 执行: raftlite read --channel #search-v2
  H-->>P: 返回最近上下文 + 更新已读游标 last_read_seq=42
  P->>H: Shell 执行: raftlite task create / update #14 --status doing
  loop 代码读写与测试期间
    P-->>O: 产生原生工具调用事件 (read / edit / bash)
    O->>H: 折叠写入 task_logs + WS 推送至右侧 #14 详情侧栏（不刷屏主群聊）
  end
  P->>H: Shell 执行: raftlite send --channel #search-v2 "已完成 #14，p99 降至 294ms"
  H->>H: 检查 last_read_seq 是否落后（无落后则落库广播；落后则返回 HELD 提示先读新消息）
  P-->>O: turn_ended -> 持久化最新 sessionId，队列归于 Idle
```

---

### 1.3 工程目录划分（控制在 ~2,500 行核心代码）

```text
raft-lite/
├── package.json                 # 核心依赖仅 4 个：@botiverse/oar, hono, @hono/node-server, ws
├── src/
│   ├── cli/
│   │   ├── main.ts              # 同构入口：无 Token 时为 `raftlite serve`；有 Token 时为 Agent 的 read/send/task CLI
│   │   └── agentGuide.md        # 注入给 Agent 的极简协作规范提示词模板（~80 行）
│   ├── db/
│   │   ├── schema.sql           # 6 张 SQLite 核心表定义
│   │   └── store.ts             # node:sqlite 同步读写封装与游标检查
│   ├── engine/
│   │   ├── oarHost.ts           # @botiverse/oar 封装：本机引擎探测、模型列表、会话续接、事件流归一
│   │   └── customAcp.ts         # 自定义 ACP 命令 / 本地兼容 API 扩展入口
│   ├── core/
│   │   ├── router.ts            # @handle 解析、频道分发、4 跳防死循环护栏
│   │   ├── agentQueue.ts        # 单 Agent 串行队列、1s 消息合并、运行中 Steer、空闲回收
│   │   └── workspace.ts         # ~/.raftlite/agents/<handle>/{ROLE.md, MEMORY.md} 初始化与读取
│   └── server/
│       ├── humanApi.ts          # 给前端 UI 用的 /api/* 路由 + WebSocket 实时广播
│       └── agentApi.ts          # 给子进程 CLI 用的 /agent-api/* 路由（含 Token 鉴权与 Held-Draft 校验）
└── web/                         # 极简黑白灰前端 (React 19 + Vite + Tailwind)
    └── src/
        ├── App.tsx              # 左栏导航 + 主视图容器
        ├── views/ChatView.tsx   # 频道群聊 + 底部实时状态条 + 可折叠右侧任务详情侧栏
        ├── views/TasksView.tsx  # Linear 式单行分组任务列表
        └── views/SetupView.tsx  # Agent 配置表单 + 新建频道 + 本地引擎连接列表
```

---

### 1.4 核心数据库 Schema（共 6 张表）與 CLI 契约

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1. 智能体配置表
CREATE TABLE agents (
  id             TEXT PRIMARY KEY,
  handle         TEXT NOT NULL UNIQUE,           -- 如 'ajie'，用于 @ajie 点名
  name           TEXT NOT NULL,                  -- 显示名，如 '阿杰'
  engine         TEXT NOT NULL,                  -- OAR runtime id: 'claude' | 'codex' | 'kimi' | 'opencode' ...
  model          TEXT,                           -- 如 'gpt-5.4-codex'
  workdir        TEXT NOT NULL,                  -- 默认本地工作目录
  session_id     TEXT,                           -- OAR 会话续接 ID
  status         TEXT NOT NULL DEFAULT 'idle',   -- 'idle' | 'working' | 'error'
  created_at     INTEGER NOT NULL
);

-- 2. 频道表
CREATE TABLE channels (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL UNIQUE,           -- 如 'search-v2'
  workdir        TEXT,                           -- 频道绑定的项目代码目录（优先于 Agent 默认目录）
  task_seq       INTEGER NOT NULL DEFAULT 0,     -- 频道内递增任务号 (#1, #2...)
  created_at     INTEGER NOT NULL
);

-- 3. 频道成员关联 + Agent 已读游标
CREATE TABLE channel_agents (
  channel_id     TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  agent_id       TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  last_read_seq  INTEGER NOT NULL DEFAULT 0,     -- 用于未读计算与 Held-Draft 新鲜度检查
  PRIMARY KEY (channel_id, agent_id)
);

-- 4. 消息表（seq 全局自增，统一驱动增量同步）
CREATE TABLE messages (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id     TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  sender_kind    TEXT NOT NULL,                  -- 'human' | 'agent' | 'system'
  sender_id      TEXT NOT NULL,                  -- 'me' 或 agent.id
  content        TEXT NOT NULL,
  task_id        TEXT REFERENCES tasks(id),      -- 若关联任务则在消息下渲染内联任务条
  hops           INTEGER NOT NULL DEFAULT 0,     -- 人类为 0，Agent 每接力一次 +1，>=4 熔断
  created_at     INTEGER NOT NULL
);

-- 5. 轻量任务表（仅 todo / doing / done 三态）
CREATE TABLE tasks (
  id             TEXT PRIMARY KEY,
  channel_id     TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  number         INTEGER NOT NULL,               -- 展示为 #14
  title          TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'done')),
  assignee_id    TEXT REFERENCES agents(id),
  source_seq     INTEGER REFERENCES messages(seq),
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  UNIQUE (channel_id, number)
);

-- 6. 任务执行步骤记录表（展示在右侧任务详情侧栏）
CREATE TABLE task_logs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id        TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id       TEXT NOT NULL,
  step_kind      TEXT NOT NULL,                  -- 'read' | 'edit' | 'bash' | 'note'
  detail         TEXT NOT NULL,                  -- 如 'src/search/rrf.ts (+84 -19)'
  created_at     INTEGER NOT NULL
);
```

**暴露给 Agent 子进程的 4 条极简 CLI 命令**：

```bash
raftlite read  --channel "#search-v2" [--limit 20]                 # 读取频道消息并推进 last_read_seq
raftlite send  --channel "#search-v2" [--task 14] <<'EOF' ... EOF  # 向频道发消息（自动校验是否有未读新消息）
raftlite task  create --channel "#search-v2" --title "..."         # 创建新任务并在群聊插入任务条
raftlite task  update 14 --channel "#search-v2" --status doing|done # 认领或更新任务状态
```

---

## 二、 全流程极简高保真界面设计图（共 6 张）

整套 UI 只使用黑白灰阶（背景 `#FFFFFF / #FAFAFA`、分割线 `#E5E5E7`、主文字 `#141416`、辅助等宽小字 `#787880`），覆盖从首次打开到日常协作的完整闭环：

````carousel
![图 1 · 本地引擎连接：OAR 自动探测本机已安装 CLI 与登录态，无需重复配 Key](./images/ui_01_engines.png)
<!-- slide -->
![图 2 · 创建与编辑 Agent：名字、引擎与模型、默认目录、ROLE.md 与 MEMORY.md 预览](./images/ui_02_agents.png)
<!-- slide -->
![图 3 · 新建频道：设置频道名、关联本地项目代码目录、勾选拉入多个协作 Agent](./images/ui_03_channel_create.png)
<!-- slide -->
![图 4 · 频道群聊主视图（侧栏收起态）：人与多 Agent 对话 + 底部单行实时执行状态提示](./images/ui_04_chat_working.png)
<!-- slide -->
![图 5 · 群聊 + 右侧任务详情联动：点击内联任务 #14 展开负责人、状态与 OAR 工具执行记录](./images/ui_05_chat_task_drawer.png)
<!-- slide -->
![图 6 · 频道任务列表视图：Linear 式极简分组单行列表（进行中 / 待办 / 已完成）](./images/ui_06_task_list.png)
````

### 各界面交互要点速览

1. **图 1 · 本地引擎连接**：打开即用 OAR 列出本机就绪的 CLI（路径、版本、可选模型），未安装的或自定义 ACP/本地 API 折叠在下方，不制造配置负担。
2. **图 2 · Agent 配置页**：左列切换 Agent，右列只有 4 个输入项 + 只读展示它自动沉淀的 `MEMORY.md`，右上角提供「重置会话」按钮。
3. **图 3 · 新建频道页**：频道绑定一个本地项目文件夹（如 `~/Workspace/apemind-search`），多选勾选要进群的 Agent，点创建直接进入对话。
4. **图 4 · 频道群聊（默认收起侧栏）**：最大程度留白给对话本身；当后台有 Agent 正在跑命令时，只在输入框正上方露出一行安静的等宽状态字（`● 阿杰 (codex) 正在执行 #14 · $ pnpm vitest...`）。
5. **图 5 · 群聊联动任务侧栏**：点击消息里的 `#14` 或底部状态行，右侧滑出 312px 窄栏查看 OAR 抓取的 `read / edit / bash` 精简轨迹，可一键标记完成或点 `✕` 收起。
6. **图 6 · 频道任务列表**：顶部从「对话」切到「任务」，以单行列表按 `进行中 / 待办 / 已完成` 分组展示本频道所有任务，点击任意一行直接回到对应上下文与详情。
