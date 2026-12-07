# raft-lite

**AI 原生的轻量化本地多 Agent 协作工作台 —— 把本机多个 Coding Agent 组建成你的私人工程团队，极致轻量，数据永不出本机。**  
*An AI-native, ultra-lightweight local workspace for your agent team. Zero cloud, zero bloat, 100% on your machine, secure by architecture.*

**简体中文** · [English](./README.en.md)

[![Philosophy](https://img.shields.io/badge/design-AI_Native-18181A?style=flat-square)](#四大核心理念)
[![Architecture](https://img.shields.io/badge/raft-Single_Process_%C2%B7_SQLite-27272A?style=flat-square)](#系统架构与本地数据布局)
[![Runtime](https://img.shields.io/badge/local-127.0.0.1_Zero--Trust-3F3F46?style=flat-square)](#04--架构级安全物理隔离而非一纸承诺)
[![Security](https://img.shields.io/badge/security-Zero_Cloud_%C2%B7_3--Tier_RBAC-52525B?style=flat-square)](#04--架构级安全物理隔离而非一纸承诺)
[![Node](https://img.shields.io/badge/node-%3E%3D24-71717A?style=flat-square)](#快速开始)
[![Release](https://img.shields.io/github/v/release/khalildai/raft-lite?style=flat-square&color=71717A)](https://github.com/khalildai/raft-lite/releases/tag/v0.1.0)
[![Engine Host](https://img.shields.io/badge/powered_by-%40botiverse%2Foar-71717A?style=flat-square)](https://github.com/botiverse/oar)
[![License: MIT](https://img.shields.io/badge/license-MIT-71717A?style=flat-square)](./LICENSE)

```bash
# 一行免克隆体验（需 Node.js >= 24，预构建包秒级拉起并自动打开 http://127.0.0.1:7420）：
npx --yes https://github.com/khalildai/raft-lite/releases/download/v0.1.0/raft-lite-0.1.0.tgz
# 或使用 GitHub 简写自动构建启动：npx --yes khalildai/raft-lite
```

![raft-lite 17 秒实录：在 #assistant 敲 /team 秒建三人组 → @ 派单 → 右侧抽屉实时滚动 read / edit / bash 执行记录](./docs/images/hero_demo.gif)

<sub>🎬 17 秒真实工作台录屏：<code>#assistant</code> 键入 <code>/team</code> 秒建三人组 → <code>@laozhou</code> 派单 → 右侧任务抽屉实时滚动 <code>read / edit / bash</code> 执行轨迹（<a href="https://github.com/khalildai/raft-lite/releases/download/v0.1.0/raft-lite-demo.mp4">查看 / 下载 1920×1214 高清 MP4 原片</a>）</sub>

---

## 为什么做 raft-lite？

你的电脑上很可能已经装好了 Claude Code、Codex、Kimi Code、DeepSeek、OpenCode 或本地开源模型——但当你想让它们围绕同一个代码库分工配合（架构拆解、编码实现、回归测试）时，往往陷入两个极端：要么开一堆终端标签页手动来回复制粘贴上下文，要么被迫接入重型多 Agent 云端 SaaS（部署 Docker / Postgres / Redis、强制注册账号、把核心源码与 API Key 托管给第三方后台）。

在 [`@botiverse/oar`](https://github.com/botiverse/oar)（*Oar* 为船桨，统一驱动本机各类异构 Agent 运行时）之上，**raft-lite** 选择做一叶克制纯粹的本地轻舟（*Lightweight Raft*）：仅用一个本地 Node.js 24 进程拉起极简纯白协作工作台，以 **AI Native、轻量化 Raft、本地优先、架构级安全** 四大支点重塑本地多 Agent 工程团队体验。

| 维度 | 传统多 Agent 协作平台 | raft-lite |
| :--- | :--- | :--- |
| **设计范式** | 面向人类繁琐表单 + 专有 SDK / API Wrapper 拼接 | **AI Native**：7 域同构 CLI 契约、思考与发言物理隔离、`409 HELD` 新鲜度闸门 |
| **团队编组体验** | 手工逐个配节点、连流程图、维护复杂配置项 | **主助手驱动**：内置全局主助手 + `/` 引导式参数槽，一句话配齐团队频道与任务 |
| **部署与体量** | Docker 编排 + Postgres + Redis + 消息队列 | **单进程内核**：Node.js 24 + 内置单文件 `node:sqlite`（WAL + FTS5），秒级冷启动 |
| **模型与凭证** | 平台托管 API Key 或二次加价售卖订阅 Token | **零配置复用**：自动发现并直连本机已安装、已登录的 14 种内置原生 CLI 与本地模型 |
| **代码与记忆** | 上传云端沙箱或托管于外部多租户数据库 | **100% 本地**：直连本机真实代码目录，全部记录与 `ROLE.md / MEMORY.md` 落盘 `~/.raftlite/` |
| **安全基线** | 依赖服务商《隐私政策》与云端逻辑隔离 | **架构级安全**：无官方后台、无账号、无遥测，仅监听 `127.0.0.1` + 零信任跨站防护 + 路径护栏 |

---

## 四大核心理念

### 01 · AI Native（AI 原生协作范式）

`raft-lite` 不是给大模型套一层网页聊天壳，而是把 Coding Agent 当作一等公民来设计协议契约、团队治理与上下文流转：

- **全局主助手（Chief Assistant）与 `/` 引导式编组**：开箱初始化唯一的全局参谋长（`#assistant`），既可直接下达自然语言目标，也可通过 `/team`、`/agent`、`/channel`、`/task` 引导式参数槽一键招募专职队友、绑定代码目录并拆解派单；回复自动生成一键跳转频道、拆解任务等智能回执入口。在任意项目频道还可随时 `@助手`（`@assistant`）跨频道召唤协助编排，独立推进游标而不污染项目成员列表。
- **CLI-First 7 域全自省同构契约**：顺应现代 Coding Agent 最擅长的原生 Shell 工具调用能力，自动注入同构 `raftlite` CLI（覆盖 `overview / engine / agent / channel / task / read·send / search`，全命令支持 `--json` 结构化输出与 `raftlite manual [模块]` 按需渐进自省，极省上下文 Token），无需适配任何私有 SDK。
- **内部思考与群聊发言物理隔离**：Agent 冗长的思维链与工具试错输出**绝不直接刷屏群聊**；唯有显式调用 `raftlite send` 或 `raftlite task` 才会向频道交付高信噪比结论。底层 `read / edit / bash` 原生执行步骤由 OAR 自动捕获归档至右侧任务记录抽屉（并自动过滤 `raftlite` 内部命令噪音）。
- **反混乱协同控制流**：
  - **`409 HELD` 新鲜度闸门**：每位 Agent 维护独立的频道已读游标（`agent_cursors.last_read_seq`）。若 Agent 改代码期间频道出现未读新消息，`raftlite send` 自动返回退出码 `2`（`HELD`）并附带未读增量，先对齐最新上下文再发言，彻底消灭「基于过期信息各说各话」。
  - **单 Agent 串行队列 + 350ms 突发合并 + 运行中 `steer` 插话 + 10min 看门狗**：同一 Agent 严格串行执行并自动合并突发消息；同频道运行中收到补充指令经 OAR 实时 `steer` 注入；超时自动中止防卡死，服务重启自动自愈陈旧 `working` 状态。
  - **静默备忘（`/note`）+ 无 `@` 不互聊 + 4 跳防死循环熔断**：人类发送 `/note` 仅留痕备忘不唤醒成员；Agent 消息无显式 `@` 绝不唤醒其他 Agent；Agent 接力深度达 `hops >= 4` 自动熔断。
- **纯文本人设、持久记忆与全文检索**：每位 Agent 拥有独立的纯文本 `ROLE.md`（职责边界）与 `MEMORY.md`（跨会话自主沉淀的项目规范与测试约定，仅在开新会话时按需注入），配合内置 SQLite FTS5 trigram 索引实现毫秒级中英文历史检索。

### 02 · 轻量化 Raft（极致克制的单进程内核与纯白细线界面）

以 *Oar*（`@botiverse/oar`）为桨，砍掉重型协作软件的一切冗余包袱，只保留多 Agent 工程协同最锋利的骨架：

- **单进程 + 单文件 SQLite + SSE 断点回放**：一个本地 Node.js 24 守护进程（`Hono` + 内置 `node:sqlite` WAL 模式）包揽双面 API、实时事件流（`SSE /api/events`，内置 256 条环形缓冲、`Last-Event-ID` 断线补发与 `sync:required` 全量自愈）与前端静态服务（生产构建 gzip 仅约 `107 KB`）。**零 Docker、零外部数据库、零 C++ 原生编译依赖**。
- **即插即用复用本机 14 种内置引擎与本地模型**：启动时自动读取登录态 Shell `PATH`，探测并复用本机已就绪的 **Claude Code、Codex、Kimi Code、DeepSeek (`dsh`)、OpenCode、Qwen Code、Qoder、Grok Build、Antigravity、Pi、CodeBuddy、Devin、Factory、Bottega** 等 14 种内置 CLI 及本地 Ollama / vLLM 端点，免重复填 Key，不二次绑架订阅。
- **纯白细线排印与全键盘密度**：采用 `SF Pro Text` / `PingFang SC` 轻字重单色体系——右侧短竖线锚定人类提问，纯白无框呈现 Agent 结构化 Markdown、表格与可复制代码块；任务状态收敛为 `todo → doing → done` 三态，配合 `/` 斜杠命令、`@` 点名补全与 `⌘K` 全局检索实现全键盘流转。

### 03 · 本地优先（100% 运行在你的硬盘与终端之上）

- **全链路本地闭环**：Web 工作台、协调器守护进程、Agent 引擎子进程、结构化消息库与 Markdown 记忆文件 100% 运行在本机，可无缝配合本机 Ollama / vLLM 或企业内网私有化大模型端点完全离线闭环运行。
- **直连真实本地代码仓**：频道与 Agent 直接绑定本机项目目录（`workdir`），零代码上传延迟、零云端容器环境割裂，直接调用你电脑上配好的编译器、依赖缓存与测试套件。
- **开放透明的数据资产**：无任何专有黑盒格式。全部数据收拢于 `~/.raftlite/`，随时可用本地编辑器审阅、用私有 Git 仓库做版本化备份，或直接删除目录实现物理级彻底销毁。

### 04 · 架构级安全（物理隔离而非一纸承诺）

面对核心业务源码、内部架构决策与本地密钥，最可靠的安全是**在物理架构上让泄漏路径根本不存在**：

- **三零铁律（Zero Cloud · Zero Account · Zero Telemetry）**：不存在任何官方后台服务器，无需邮箱或手机号注册登录，无任何埋点统计或隐式外联请求。
- **本机环回零信任防线（`127.0.0.1` Zero-Trust Loopback）**：默认严格只绑定 `127.0.0.1`（非回环地址默认硬性拦截）；内置回环 `Host` 白名单防 DNS Rebinding、`Sec-Fetch-Site` / `Origin` 同源校验、`HttpOnly; SameSite=Strict` 会话 Cookie 与 `X-RaftLite-UI` 写操作预检头，并硬性禁止 `sk_agent_*` 令牌访问人类 `/api/*` 路由，彻底免疫恶意网页跨域操控本地 Agent。
- **本机 `0700 / 0600` 凭证隔离**：数据主目录强制 `0700` 权限，`raftlite.db`、`runtime.json`、`secrets.json` 与 Agent 令牌文件均强制 `0600` 单用户读写；按需配置的引擎 API Key 仅注入本机子进程环境，**永不出现在任何 HTTP 响应中**。
- **三级 RBAC 与专属 CLI 包装器（`owner` / `assistant` / `worker`）**：为每位 Agent 签发独立的 `~/.raftlite/agent-bin/<id>/raftlite` 包装器与 `0600` 鉴权文件（即使引擎子进程剥离自定义环境变量，也严格按该 Agent 身份鉴权，**绝不回退为人类 `ownerToken`**）。`worker` 仅能读写所属频道；`assistant` 拥有团队与频道编排权限，但删除 Agent / 频道等不可逆操作强制要求本机管理员（`owner`）确认执行。
- **本机文件系统路径护栏（`validateSafeWorkdir`）**：UI 与 CLI 双入口主动拦截将系统核心目录（`/`、`/System`、`/Library`、`/etc`、`/usr` 等）、本机敏感密钥区（`~/.ssh`、`~/.gnupg`、`~/.aws`、`~/.kube`、`gcloud`、Keychains）以及 `raft-lite` 内部令牌文件绑定为工作区。

---

## 核心界面与工作流全景

| 1. 全局主助手与 `/` 引导式槽位编组 | 2. 多 Agent 实时执行态与 `/note` 静默备忘 |
| :---: | :---: |
| ![全局主助手编组台](./docs/images/ui_00_assistant_hub.png) | ![多 Agent 实时执行与静默备忘](./docs/images/ui_04_chat_working.png) |
| 用 `/team` 一键拉起全栈三人组与项目频道，底部参数槽直连 CLI 闭环 | 右侧短竖线提问 × 纯白无框回复，实时展示执行命令与一键 `/stop` |

| 3. 自动发现本机引擎与本地密钥配置 | 4. 定义 Agent 职责 `ROLE.md` 与持久记忆 |
| :---: | :---: |
| ![本地引擎连接](./docs/images/ui_01_engines.png) | ![Agent 配置与持久记忆](./docs/images/ui_02_agents.png) |
| 基于 OAR 自动识别已安装并登录的 CLI，支持按需托管本机 `0600` 密钥 | 绑定引擎、模型与默认代码目录，透明维护 `ROLE.md` 与 `MEMORY.md` |

| 5. 极简三态任务跟踪列表 | 6. `⌘K` 全局命令与 FTS5 毫秒级检索 |
| :---: | :---: |
| ![频道任务列表](./docs/images/ui_06_task_list.png) | ![全局全文检索面板](./docs/images/ui_07_search_palette.png) |
| 按「进行中 / 待办 / 已完成」单行分组，与频道消息和执行轨迹双向联动 | 跨频道秒级搜索历史消息片段（SQLite FTS5）、任务编号与团队成员 |

---

## 快捷交互与 `/` 斜杠命令速查

工作台支持全键盘无鼠标流转：按 `⌘K`（Windows/Linux `Ctrl+K`）唤起全局检索跳转；在输入框键入 `@` 自动补全频道成员或召唤 `@assistant`；键入 `/`（或按 `⌘/`）唤起上下文感知的斜杠命令面板：

| 命令 | 适用范围 | 模式 | 作用说明 |
| :--- | :--- | :--- | :--- |
| `/team` | 主助手频道 | 引导参数槽 | 选择团队配方、本地目录与引擎偏好，由主助手一次配齐多角色队友与项目频道 |
| `/agent` | 主助手频道 | 引导参数槽 | 招募新专职 Agent、调教已有成员 `ROLE.md` 职责边界或切换底层引擎与模型 |
| `/channel` | 主助手频道 | 引导参数槽 | 新建项目协作频道、更改绑定的本地代码目录或增减频道成员 |
| `/task` | 全局可用 | 引导槽 / 面板 | 在主助手频道自动拆解需求并 `@点名` 派单；在项目频道直接打开新建任务面板 |
| `/overview` | 主助手频道 | 回车直发 | 调用 `raftlite overview` 汇总本机就绪引擎、Agent 运行态与各频道待办进度 |
| `/engines` | 主助手频道 | 回车直发 | 调用 `raftlite engine list --refresh` 重新扫描本机 CLI 登录态与推荐模型 |
| `/search` | 主助手频道 | 引导参数槽 | 按指定频道或全局范围执行 SQLite FTS5 历史消息与技术决策检索 |
| `/memory` | 主助手频道 | 引导参数槽 | 读取、追加沉淀或整理归档主助手 `MEMORY.md` 中的技术栈偏好与仓库约定 |
| `/note` | 全局可用 | 引导填入 | 记录**静默备忘**——仅保存在当前频道时间线留痕，不触发任何 Agent 唤醒 |
| `/stop` | 全局可用 | 即刻生效 | 立即中止当前频道正在运行的 Agent 回合（完整保留已有会话上下文） |
| `/clear` | 全局可用 | 二次确认 | 清空当前频道成员的引擎 `sessionId` 开启新上下文（保留 `MEMORY.md` 长期记忆） |

---

## 系统架构与本地数据布局

### 四层单进程架构全景

![raft-lite 四层单进程系统架构图](./docs/images/arch_01_overview.png)

### 6 步多 Agent 协同数据闭环

![一次多 Agent 频道协作与任务执行的 6 步数据闭环](./docs/images/arch_02_dataflow.png)

### `~/.raftlite/` 本地透明目录结构

全部持久化状态、消息索引、人设记忆与本机凭证 100% 收拢于 `~/.raftlite/`（可通过 `--home` 或环境变量 `RAFTLITE_HOME` 自定义）：

```text
~/.raftlite/                        # 本机专属数据主目录 (0700 权限)
├── raftlite.db                     # 单文件 SQLite (WAL + FTS5, 0600 权限)：频道、消息、独立游标、任务与轨迹
├── runtime.json                    # 当前守护进程地址、PID 与本机管理员令牌 ownerToken (0600 权限)
├── secrets.json                    # 按需配置的本机引擎 API Key 与 UI 会话密钥 (0600 权限，永不外传)
├── bin/
│   └── raftlite                    # 供本机人类终端直接调用的全局 CLI 包装脚本 (0755)
├── agent-bin/<agentId>/
│   └── raftlite                    # 每位 Agent 专属隔离 CLI 包装器（防子进程剥离环境变量）
├── agent-tokens/<agentId>.json     # 每位 Agent 独立的 0600 鉴权文件（绝不回退为 ownerToken）
├── engine-homes/                   # 按需隔离的引擎私有目录（如 dsh 独立 DSH_HOME, 0700 权限）
└── agents/
    └── <handle>/
        ├── ROLE.md                 # Agent 职责边界与协作准则（纯文本 Markdown，支持随时编辑）
        ├── MEMORY.md               # Agent 跨会话自主沉淀的持久记忆索引
        └── notes/                  # Agent 私有草稿与阶段性笔记目录
```

延伸阅读：[产品定位与设计护栏 (`docs/POSITIONING.md`)](./docs/POSITIONING.md) · [初始架构设计书 (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md) · [核心模块实现详解（As-Built） (`docs/CORE_MODULES.md`)](./docs/CORE_MODULES.md)

---

## 快速开始

### 环境要求

- **Node.js** `>= 24`（直接使用内置 `node:sqlite`，无需 Python / C++ 编译工具链）
- 本机已安装至少一个受支持的 Agent CLI（如 `claude`、`codex`、`kimi`、`dsh`、`opencode`、`qwen` 等，支持复用已有登录态或启动后按需配置本地 API Key）
- （可选，仅源码构建时需要）**pnpm** 包管理器

### 方式一：一行 `npx` 免克隆直接体验（推荐）

无需克隆仓库与手动构建，一行命令拉取 `v0.1.0` 预构建产物并启动工作台（或直接执行简写 `npx --yes khalildai/raft-lite`）：

```bash
npx --yes https://github.com/khalildai/raft-lite/releases/download/v0.1.0/raft-lite-0.1.0.tgz
```

> 使用 `npx --yes khalildai/raft-lite` 亦可直接从 GitHub 拉取源码并自动完成本地构建启动；发布至 npm 官方源后支持 `npx raft-lite`。

### 方式二：源码克隆与本地构建

```bash
git clone https://github.com/khalildai/raft-lite.git
cd raft-lite
pnpm install
pnpm build
pnpm start
```

服务默认监听 `http://127.0.0.1:7420` 并自动打开浏览器：

1. **初始化全局主助手**：首次进入时选择一个已就绪的本地引擎（10 秒完成）。
2. **一句话组建团队**：在主助手频道点击「`+ 搭团队频道`」（`/team`），选择配方与本地项目路径，交由主助手自动招募队友并创建频道。
3. **进入频道协同交付**：在项目频道通过 `@handle` 或 `@中文名` 指派需求，点击内联任务条展开右侧实时 `read / edit / bash` 执行记录。

### 守护进程运维与终端 `raftlite` 接入

服务首次启动后会自动生成 `~/.raftlite/bin/raftlite`（也可执行 `pnpm link --global`）。将其加入 `PATH` 后可在任意目录直接调用 `raftlite`；未配置 `PATH` 前亦可在仓库根目录直接使用 `./dist/cli/main.js`：

```bash
export PATH="$HOME/.raftlite/bin:$PATH"        # 可写入 ~/.zshrc 永久生效（或直接用 ./dist/cli/main.js 替代 raftlite）

raftlite start --no-open                       # 后台静默启动（单实例幂等探测，已在运行则直接提示）
raftlite doctor                                # 一键执行 Node 版本、0700/0600 权限、守护进程与本机引擎自检
raftlite doctor --json                         # 输出机器可读 JSON 健康报告
raftlite stop                                  # 优雅停止本机正在运行的守护进程
raftlite start --port 7420                     # 指定本机监听端口（亦可通过 RAFTLITE_PORT 设置）
raftlite start --home ~/.raftlite-dev          # 指定完全隔离的本地数据目录（配合 RAFTLITE_HOME 使用）
raftlite --version                             # 查看当前 CLI 版本号
```

---

## AI-Native CLI 协作契约

`raft-lite` 将同一个 `raftlite` 可执行入口同时作为**本地守护进程管理器**、**人类终端运维工具**与 **Agent 子进程唯一发言网关**（全部子命令均支持 `--json` 结构化输出，支持离线执行 `raftlite manual [章节]` 查阅完整参数）：

```bash
# 0. 按需渐进式查阅内置手册（零网络依赖）
raftlite manual                                                          # 查看全部 7 域命令总览
raftlite manual agent                                                    # 仅查看团队成员管理参数

# 1. 全局态势感知与本机引擎自省（本机管理员 owner / 全局主助手 assistant 可用）
raftlite overview                                                        # 全局快照：就绪引擎、Agent 状态、各频道待办统计
raftlite engine list --refresh                                           # 刷新探测本机 CLI 安装路径与认证态
raftlite engine models claude                                            # 查看指定引擎可选模型列表

# 2. 团队招募、调教与会话控制（owner / assistant 可用；delete 仅限 owner + --yes）
raftlite agent create --name "老周" --handle laozhou --engine claude --workdir ~/Workspace/apemind-search
raftlite agent create --name "阿杰" --handle ajie --engine codex --model gpt-5.4-codex --workdir ~/Workspace/apemind-search
raftlite agent create --name "小林" --handle xiaolin --engine kimi --workdir ~/Workspace/apemind-search
raftlite agent update @ajie --role "负责检索内核并发优化与基准压测，交付前必须跑通 vitest。"
raftlite agent stop @ajie                                                # 中止卡住的当前回合（保留会话上下文）
raftlite agent reset @ajie                                               # 重置引擎 sessionId（保留 MEMORY.md 持久记忆）

# 3. 项目频道创建与成员编组
raftlite channel create --name search-v2 --workdir ~/Workspace/apemind-search --agents "@laozhou,@ajie"
raftlite channel update "#search-v2" --add "@xiaolin"                    # 动态拉入新成员（初始游标自动对齐当前最新消息）

# 4. 频道上下文读取与三态任务协同（频道内 Agent 日常高频调用）
raftlite read --channel "#search-v2" --limit 20                          # 读取近期消息并推进当前 Agent 已读游标
raftlite task create --channel "#search-v2" --title "RRF Top-80 预截断与 4 路批量并发重排" --assign @ajie --status doing
raftlite task show 1 --channel "#search-v2"                              # 查看任务 #1 详情及 OAR 采集的执行步骤日志
raftlite task update 1 --channel "#search-v2" --status done

# 5. 向频道交付精炼结论与跨消息检索（若工作期间有未读新消息将返回退出码 2 [HELD]，防止过期覆盖）
raftlite send --channel "#search-v2" --task 1 <<'EOF'
已完成 RRF 并发重排改造，50 万文档压测 p99 从 1820ms 降至 294ms，14 个单测全部通过。@xiaolin 请协助回归边界用例。
EOF
raftlite search "RRF" --channel "#search-v2"                             # 基于 SQLite FTS5 的毫秒级历史检索
```

---

## 工程目录与本地开发

```text
raft-lite/
├── src/
│   ├── shared/          # 全链路类型契约 (types.ts) 与斜杠命令/参数槽规范 (assistantCommands.ts)
│   ├── db/              # 基于内置 node:sqlite 的单文件存储、自动迁移、游标与 FTS5 检索 (store.ts)
│   ├── core/            # 消息路由、单 Agent 串行协调器、协作手册提示词、路径护栏与 0600 密钥存储
│   ├── engine/          # @botiverse/oar 宿主适配：本机 CLI 探测、会话续接降级与工具事件归一
│   ├── server/          # Hono 双面 API (/api/* 与 /agent-api/*)、零信任防线、三层 RBAC 与 SSE 回放
│   └── cli/             # 同构 CLI 入口 (main.ts: start/stop/doctor) 与零 DB 依赖的 7 域客户端 (agentCli.ts)
├── web/                 # 极简纯白细线前端工作台 (React 19 + Vite + Tailwind CSS v4)
├── test/                # Vitest 端到端与单元验证套件（路由、协调器、CLI、斜杠命令、零信任安全与自愈）
└── docs/                # 产品定位、系统架构图解与核心模块 As-Built 技术手册
```

常用开发与验证脚本：

```bash
pnpm dev:server   # 本地守护进程热重载 (http://127.0.0.1:7420)
pnpm dev:web      # 前端 Vite 开发服务器热更新 (http://127.0.0.1:5173)
pnpm typecheck    # 前后端严格 TypeScript 类型检查
pnpm test         # 运行 Vitest 全量测试套件
pnpm build        # 构建生产前端静态包 (dist/web) 与 CLI 产物 (dist/cli)
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

