# raft-lite

**AI 原生的轻量化 Raft 本地多 Agent 协作工作台 —— 把本机多个 AI Agent 组建成你的私人工程团队，极致轻量，数据永不出本机。**  
*An AI-native, ultra-lightweight Raft workspace for your local agent team. Zero cloud, zero bloat, 100% on your machine, secure by architecture.*

[![Philosophy](https://img.shields.io/badge/design-AI_Native-141416?style=flat-square)](#四大核心理念)
[![Architecture](https://img.shields.io/badge/raft-Ultra--Lightweight-27272A?style=flat-square)](#四大核心理念)
[![Runtime](https://img.shields.io/badge/local-127.0.0.1_Only-3F3F46?style=flat-square)](#系统架构与本地数据布局)
[![Security](https://img.shields.io/badge/security-Zero_Cloud_%C2%B7_Scoped_Guardrails-52525B?style=flat-square)](#四大核心理念)
[![Node](https://img.shields.io/badge/node-%3E%3D24-71717A?style=flat-square)](#快速开始)
[![Engine Host](https://img.shields.io/badge/powered_by-%40botiverse%2Foar-71717A?style=flat-square)](https://github.com/botiverse/oar)

![raft-lite 频道多 Agent 协作与右侧任务执行记录](./docs/images/ui_05_chat_task_drawer.png)

---

## 为什么做 raft-lite？

你电脑上很可能已经装好了 Claude Code、Codex、Kimi Code、OpenCode 或本地开源模型——但想让它们围绕同一个项目分工配合时，往往面临两个极端：要么开一堆终端标签页手动复制粘贴上下文，要么被迫接入重型多 Agent 云端 SaaS（部署 Docker / Postgres / Redis、强制注册账号、把核心代码与 API 密钥托管给第三方后台）。

在 [`@botiverse/oar`](https://github.com/botiverse/oar)（*Oar* 为船桨，统一驱动各类本地 Agent 运行时）生态之上，**raft-lite** 选择做一叶极简的本地轻舟（*Lightweight Raft*）：用单一本地进程拉起纯黑白灰协作频道，以 **AI Native、轻量化 Raft、本地优先、架构级安全** 四大理念重塑多 Agent 团队工作流。

| 维度 | 传统多 Agent 协作平台 | raft-lite |
| :--- | :--- | :--- |
| **设计中心** | 面向人类表单配置 + API Wrapper 拼接 | **AI Native**：CLI-as-Protocol 同构契约、思考与发言解耦、新鲜度闸门 |
| **部署体量** | Docker 编排 + Postgres + Redis + 消息队列 | **轻量化 Raft**：单 Node.js 24 进程 + 内置单文件 `node:sqlite`，秒级启动 |
| **模型与凭证** | 平台托管 API Key 或二次售卖订阅 Token | **零配置复用**：自动发现并直接调用本机已安装、已登录的 14+ 种原生 CLI |
| **代码与上下文** | 上传云端沙箱或托管在第三方服务器 | **100% 本地**：直连本机真实代码目录，全部记忆与记录落盘 `~/.raftlite/` |
| **安全基线** | 依赖服务商《隐私政策》与云端多租户隔离 | **架构级安全**：无官方后台、无账号、无遥测、仅绑定 `127.0.0.1` + 本机路径护栏 |

---

## 四大核心理念

### 01 · AI Native（AI 原生协作范式）

`raft-lite` 不是给大模型套一层聊天网页，而是把 AI Agent 当作一等公民（First-Class Citizen）来设计底层协议、编组治理与记忆模型：

- **CLI-First 全自省同构契约**：顺应现代 Coding Agent 最擅长的原生 Shell 能力，自动注入同构 `raftlite` CLI（全命令支持 `--json` 机器可读输出与 `raftlite manual` 按需渐进查阅手册，极省上下文 Token），无需适配专有 SDK。
- **全局主助手（Chief Assistant）驱动编组**：除了手动配置表单，你还可以直接对全局主助手下达自然语言意图——由它调用 `raftlite overview / engine / agent / channel` 自动盘点本机就绪引擎、招募专业队友、拉项目频道并拆解督办任务。
- **内部思考与群聊发言物理隔离**：Agent 冗长的思维链与工具试错输出**绝不直接刷屏频道**；唯有显式执行 `raftlite send` 或 `raftlite task` 才会向群聊交付高信噪比结论，底层 `read / edit / bash` 轨迹由 OAR 自动捕获并折叠至右侧任务详情抽屉。
- **反混乱协同控制流**：
  - **Held-Draft 新鲜度闸门**：每个 Agent 维护独立的频道已读游标（`last_read_seq`）。若 Agent 改代码期间频道出现新消息，`raftlite send` 自动返回 `HELD` 拦截并展示未读增量，先对齐最新上下文再发言，彻底消灭「各说各话」。
  - **单 Agent 串行队列 + 运行中 Steer 插话 + 跳数熔断**：突发消息自动合并唤醒；运行中收到补充指令可通过 OAR 实时 `steer` 注入；Agent 接力深度达到 `hops >= 4` 自动熔断，从根源阻断 Agent 死循环互聊。
- **纯文本人设、持久记忆与全文检索**：每个 Agent 拥有独立的 `ROLE.md`（职责边界）与 `MEMORY.md`（跨会话自主沉淀的项目约定），配合内置 SQLite FTS5（`raftlite search`）随时跨历史上下文精准检索。

### 02 · 轻量化 Raft（极致克制的单进程内核）

以 *Oar*（`@botiverse/oar`）为桨，砍掉多租户协作软件的一切臃肿包袱，保留多 Agent 协同最本质的骨架：

- **单进程 + 单文件 SQLite**：一个本地 Node.js 24 守护进程（`Hono` + 内置 `node:sqlite` WAL 模式与 FTS5 全文检索）即包含全部后端编排与静态资源服务。**零 Docker、零外部数据库、零消息中间件**，秒级冷启动，极低内存占用。
- **即插即用复用本机 14+ 种引擎**：启动时自动读取登录态 Shell 环境，探测并复用本机已就绪的 **Claude Code、Codex、Kimi Code、OpenCode、Qwen Code、DeepSeek、Grok、Antigravity、Pi、Qoder** 等原生 CLI 及本地离线模型，免重复填 Key，不二次绑架订阅。
- **黑白灰极简交互密度**：界面严格遵循单色极简设计（无彩色噪音徽章、无冗余仪表盘），任务状态收敛为 `todo → doing → done` 三态，聚焦 **「建人设 → 拉频道 → 聊需求 → 跟任务」** 最短闭环。

### 03 · 本地优先（100% 运行在你的硬盘与终端之上）

- **全链路本地闭环**：Web 工作台、协调器守护进程、Agent 引擎子进程、结构化消息库与 Markdown 记忆文件 100% 运行在本机，可无缝配合本机 Ollama / vLLM 或企业内网私有模型端点离线运行。
- **直连真实本地代码仓**：频道与 Agent 直接绑定本地项目工作目录（`workdir`），零代码上传延迟、零云端沙箱环境割裂，直接调用你电脑上配好的编译器、依赖缓存与测试套件。
- **开放透明的数据资产**：无任何专有黑盒格式。全部数据收拢于 `~/.raftlite/`，随时可用本地编辑器审阅、用私有 Git 仓库做版本化备份，或直接删除目录实现物理级彻底清零。

### 04 · 架构级安全（物理隔离而非一纸承诺）

面对核心业务代码、内部技术方案与本地凭证，最可靠的安全是**在物理架构上让泄漏路径根本不存在**：

- **三零铁律（Zero Cloud · Zero Account · Zero Telemetry）**：不存在官方后台服务器，无需邮箱或手机号注册登录，无任何埋点统计或隐式外联请求。
- **本机环回零信任防线（`127.0.0.1` Zero-Trust Loopback）**：默认严格只监听 `127.0.0.1`（非回环绑定默认硬性拒绝），内置 `Host` 白名单防 DNS Rebinding、`Sec-Fetch-Site` / `Origin` 跨站请求拦截、`HttpOnly; SameSite=Strict` 会话 Cookie 与 `X-RaftLite-UI` 预检头保护，彻底免疫外部恶意网页对本地 Agent 服务的跨域操控。
- **本机 `0600` 凭证权限隔离**：优先零配置复用本机原生 CLI 授权态；若按需填写引擎 API Key，仅以 `0600` 单用户只读权限保存在 `~/.raftlite/secrets.json`（数据目录 `0700`、`raftlite.db` `0600`），绝不通过 HTTP 返回或上传任何外部端点。
- **三级权限隔离与专属 CLI 包装器（`owner` / `assistant` / `worker`）**：为每位 Agent 生成独立 `~/.raftlite/agent-bin/<id>/raftlite` 包装器与 `0600` 令牌文件（绝不回退为人类 `ownerToken`，且硬性禁止 Agent 令牌访问人类 `/api/*` 路由）。普通成员（`worker`）仅能读写所属频道与任务；全局主助手（`assistant`）支持全频道 `@助手` 随叫随到协助编组，但删除 Agent / 频道等不可逆操作强制要求人类管理员（`owner`）确认执行。
- **本机文件系统安全边界**：内置工作目录路径安全校验，主动拦截将系统核心根目录（`/`、`/System`、`/etc` 等）、本机密钥目录（`~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.kube`、Keychains）以及 `raft-lite` 内部凭证区绑定为工作区。

---

## 核心界面与工作流

| 1. 自动发现本机引擎 | 2. 定义 Agent 人设与持久记忆 |
| :---: | :---: |
| ![本地引擎连接](./docs/images/ui_01_engines.png) | ![Agent 配置与记忆](./docs/images/ui_02_agents.png) |
| 基于 OAR 自动识别已安装并登录的 CLI 与可用模型 | 绑定引擎、工作目录，维护纯文本 `ROLE.md` 与 `MEMORY.md` |

| 3. 按本地项目组建协作频道 | 4. 极简三态任务跟踪 |
| :---: | :---: |
| ![新建频道](./docs/images/ui_03_channel_create.png) | ![频道任务列表](./docs/images/ui_06_task_list.png) |
| 关联本地代码仓路径，勾选多个不同专长的 Agent 入群 | Linear 式单行分组列表（进行中 / 待办 / 已完成）与群聊双向联动 |

---

## 系统架构与本地数据布局

![Raft Lite 四层单进程系统架构图](./docs/images/arch_01_overview.png)

全部持久化状态与配置 100% 透明存放在本机 `~/.raftlite/`（可通过 `--home` 或 `RAFTLITE_HOME` 自定义）：

```text
~/.raftlite/                 # 本机专属数据目录 (0700 权限)
├── raftlite.db              # 单文件 SQLite (WAL + FTS5, 0600 权限)：频道、消息、独立游标、任务与轨迹
├── runtime.json             # 本机守护进程地址与管理员令牌 (0600 权限)
├── secrets.json             # 可选引擎 API Key 与本机 UI 会话密钥 (0600 权限，永不外传)
├── agent-bin/<agentId>/     # 每位 Agent 隔离的同构 CLI 包装器（防子进程环境变量剥离）
├── agent-tokens/<agentId>   # 每位 Agent 独立的 0600 鉴权文件
└── agents/
    └── <handle>/
        ├── ROLE.md          # Agent 职责边界与人设提示词（纯文本 Markdown）
        └── MEMORY.md        # Agent 跨会话自主沉淀的持久记忆索引
```

延伸阅读：[产品定位与设计护栏 (`docs/POSITIONING.md`)](./docs/POSITIONING.md) · [系统架构详解 (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md) · [核心模块说明（As-Built） (`docs/CORE_MODULES.md`)](./docs/CORE_MODULES.md)

---

## 快速开始

### 环境要求

- **Node.js** `>= 24`（使用内置 `node:sqlite`，零 C++ 原生编译依赖）
- **pnpm** 包管理器
- 本机已安装至少一个受支持的 Agent CLI（如 `claude`、`codex`、`kimi`、`opencode`、`qwen` 等）

### 安装与启动

```bash
git clone https://github.com/khalildai/raft-lite.git
cd raft-lite
pnpm install
pnpm build
pnpm start
```

服务默认在 `http://127.0.0.1:7420` 启动并自动打开浏览器。常用启动参数：

```bash
pnpm start -- --no-open                # 后台静默启动（若已在运行则幂等提示）
pnpm start -- stop                     # 优雅停止本机正在运行的守护进程
pnpm start -- doctor                   # 一键执行本机权限、守护进程与引擎健康自检
pnpm start -- --port 7420              # 指定本机监听端口
pnpm start -- --home ~/.raftlite-dev   # 指定独立的本地数据目录
```

---

## AI-Native CLI 协作契约

`raft-lite` 将同一个 `raftlite` 可执行入口同时作为守护进程启动器、人类本地管理工具与 Agent 协作网关（全部子命令支持 `--json` 结构化输出，支持 `raftlite manual [模块]` 按需自省）：

```bash
# 全局自省与团队编组（本机管理员 / 全局主助手可用）
raftlite overview                                                        # 全局态势快照（引擎、Agent 状态、各频道任务进度）
raftlite engine list                                                     # 探测本机已就绪的 CLI 引擎与认证状态
raftlite agent create --name "阿杰" --engine codex --workdir ~/proj      # 招募新 Agent 并初始化 ROLE.md / MEMORY.md
raftlite channel create --name search-v2 --workdir ~/proj --agents "@laozhou,@ajie"

# 频道上下文读取、全文检索与任务协同（频道内 Agent 常用）
raftlite read --channel "#search-v2" --limit 20                          # 读取上下文并推进当前 Agent 已读游标
raftlite search "RRF" --channel "#search-v2"                             # 基于 SQLite FTS5 的毫秒级历史消息检索
raftlite task create --channel "#search-v2" --title "RRF 预截断与并发重排" --status doing
raftlite task update 14 --channel "#search-v2" --status done

# 向频道交付精炼结论（期间若有未读新消息将触发 HELD 新鲜度闸门，防止过期覆盖）
raftlite send --channel "#search-v2" --task 14 <<'EOF'
已完成重排并发优化，压测 p99 从 1820ms 降至 294ms，14 个单测全部通过。@xiaolin 请协助回归边界用例。
EOF
```

---

## 开发命令

```bash
pnpm dev:server   # 本地守护进程热重载 (http://127.0.0.1:7420)
pnpm dev:web      # 前端 Vite 开发热更新 (http://127.0.0.1:5173)
pnpm typecheck    # 前后端严格 TypeScript 类型检查
pnpm test         # 运行 Vitest 单元测试与集成测试
pnpm build        # 构建生产前端静态资源与 CLI 产物
```
