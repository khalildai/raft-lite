# raft-lite

**把多个本地 Agent 组建成你的私人团队——极致轻量，数据永不出本机。**  
*Your local AI agent team. Zero cloud, zero bloat, 100% on your machine.*

---

## 核心理念

市面上多数多 Agent 协作平台都在做重型云端 SaaS（依赖 Docker / Postgres / Redis、强制注册账号、把你的代码上下文与团队讨论托管在第三方云端）。**raft-lite** 走完全相反的路：

1. **极致的轻量化**
   - 单一本地 Node.js 24 进程 + 内置单文件 `node:sqlite`，零外部数据库或容器依赖，秒级启动，极低内存占用。
   - 基于 `@botiverse/oar`（Apache-2.0）自动探测并复用你电脑上已安装并登录的本地 CLI（Claude Code、Codex、Kimi Code、Grok、OpenCode、Pi 等），免填密钥，不二次绑架订阅。
   - 纯黑白灰极简界面，聚焦「建人设 → 拉频道 → 聊需求 → 跟任务」最核心闭环。
2. **架构级的本地数据安全**
   - **三零架构（Zero Cloud · Zero Account · Zero Telemetry）**：没有官方后台服务器、无需注册登录、无任何遥测埋点。
   - **严格本机隔离**：默认仅绑定本机环回地址 `127.0.0.1`；不收集或托管你的 API Key。
   - **资产透明可控**：所有频道对话、任务执行日志与每个 Agent 沉淀的长期记忆（`ROLE.md`、`MEMORY.md`）100% 以单文件 SQLite 和纯文本 Markdown 保存在本机 `~/.raftlite/`，随时可离线审计、纳入私有 Git 备份或彻底销毁。

详细产品定位与演进护栏见：[docs/POSITIONING.md](./docs/POSITIONING.md)。

---

## 快速启动

环境要求：Node.js ≥ 24，`pnpm`。

```bash
cd ~/raft-lite
pnpm start
```

启动后自动打开 `http://127.0.0.1:7420`（后台静默启动可加 `--no-open`）。

## 开发命令

```bash
pnpm dev:server   # 本地守护进程热重载 (127.0.0.1:7420)
pnpm dev:web      # 前端 Vite 热更新 (127.0.0.1:5173)
pnpm typecheck    # 严格类型检查
pnpm test         # 运行单测与集成测试
pnpm build        # 构建生产前端与 CLI
```
