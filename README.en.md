# raft-lite

**An AI-native, ultra-lightweight local workspace for multi-agent software engineering — turn the coding agents already on your machine into one private team. Zero cloud, zero bloat, 100% local.**

[简体中文](./README.md) · **English**

[![Philosophy](https://img.shields.io/badge/design-AI_Native-18181A?style=flat-square)](#four-core-pillars)
[![Architecture](https://img.shields.io/badge/raft-Single_Process_%C2%B7_SQLite-27272A?style=flat-square)](#architecture--local-data-layout)
[![Runtime](https://img.shields.io/badge/local-127.0.0.1_Zero--Trust-3F3F46?style=flat-square)](#04--security-by-architecture-physical-isolation-not-privacy-promises)
[![Security](https://img.shields.io/badge/security-Zero_Cloud_%C2%B7_3--Tier_RBAC-52525B?style=flat-square)](#04--security-by-architecture-physical-isolation-not-privacy-promises)
[![Node](https://img.shields.io/badge/node-%3E%3D24-71717A?style=flat-square)](#quick-start)
[![Release](https://img.shields.io/github/v/release/khalildai/raft-lite?style=flat-square&color=71717A)](https://github.com/khalildai/raft-lite/releases/tag/v0.1.0)
[![Engine Host](https://img.shields.io/badge/powered_by-%40botiverse%2Foar-71717A?style=flat-square)](https://github.com/botiverse/oar)
[![License: MIT](https://img.shields.io/badge/license-MIT-71717A?style=flat-square)](./LICENSE)

```bash
# Try in 1 line without cloning (requires Node.js >= 24, opens http://127.0.0.1:7420):
npx --yes https://github.com/khalildai/raft-lite/releases/download/v0.1.0/raft-lite-0.1.0.tgz
# Or run via short GitHub spec (auto-builds locally): npx --yes khalildai/raft-lite
```

![raft-lite 17s live recording: /team instant 3-agent setup in #assistant -> @mention dispatch -> real-time read / edit / bash trace drawer](./docs/images/hero_demo.gif)

<sub>🎬 17s live recording: <code>/team</code> instant 3-agent setup in <code>#assistant</code> → <code>@laozhou</code> dispatch → live <code>read / edit / bash</code> execution drawer (<a href="https://github.com/khalildai/raft-lite/releases/download/v0.1.0/raft-lite-demo.mp4">watch / download 1920×1214 HD MP4</a>)</sub>

---

## Why `raft-lite`?

You probably already have **Claude Code, Codex, Kimi Code, DeepSeek, OpenCode**, or local open-weight models installed on your laptop. Yet the moment you want them to collaborate on the same repository — architecture breakdown, implementation, and regression testing — you are forced between two bad options: juggling a dozen terminal tabs while copy-pasting context by hand, or adopting a heavyweight multi-agent SaaS stack (Docker + Postgres + Redis, mandatory accounts, and shipping proprietary source code and API keys to someone else's cloud).

Built on [`@botiverse/oar`](https://github.com/botiverse/oar) (*Oar* — a unified host runtime for heterogeneous local coding agents), **raft-lite** is the *Lightweight Raft*: a single local Node.js 24 daemon serving a crisp, distraction-free workspace anchored on four engineering pillars: **AI-Native Coordination, Lightweight Single-Process Kernel, Local-First Execution, and Security by Architecture**.

| Dimension | Traditional Multi-Agent Platforms | `raft-lite` |
| :--- | :--- | :--- |
| **Coordination Model** | Human-heavy forms + proprietary SDK wrappers | **AI-Native**: 7-domain isomorphic CLI contract, CoT isolated from channel chat, `409 HELD` freshness gate |
| **Team Setup** | Wiring DAG nodes, YAML files, and brittle prompts | **Chief Assistant**: built-in `#assistant` + guided `/` parameter slots spin up a full team & channel in one prompt |
| **Footprint** | Docker Compose + Postgres + Redis + message queues | **Single Process**: Node.js 24 + built-in `node:sqlite` (WAL + FTS5), cold-starts in under a second |
| **Models & Auth** | Hosted API keys or marked-up token reselling | **Zero-Config Reuse**: auto-discovers 14 native local CLIs & sessions already authenticated on your machine |
| **Code & Memory** | Uploaded to cloud sandboxes or multi-tenant DBs | **100% Local**: binds directly to real local repo paths; all logs and `ROLE.md / MEMORY.md` live in `~/.raftlite/` |
| **Security Baseline** | Trusting vendor privacy policies & logical isolation | **Architectural Isolation**: zero cloud, zero account, zero telemetry, `127.0.0.1` zero-trust guard & path guardrails |

---

## Four Core Pillars

### 01 · AI-Native Coordination Paradigm

`raft-lite` is not a web chat wrapper bolted onto an LLM API. Coding agents are treated as first-class citizens across protocol design, concurrency control, and context hygiene:

- **Global Chief Assistant (`#assistant`) & Guided `/` Slots**: Out of the box, a single Chief Assistant (`#assistant`) orchestrates your workspace. Describe goals in plain language or use guided parameter slots (`/team`, `/agent`, `/channel`, `/task`) to recruit specialized teammates, bind local repositories, and dispatch tasks. Replies automatically render one-click smart action receipts (e.g., jumping straight into `#search-v2`). You can also summon `@assistant` inside any project channel without polluting its member roster.
- **CLI-First 7-Domain Isomorphic Contract**: Instead of forcing agents through brittle tool schemas or custom SDKs, `raft-lite` injects a single `raftlite` binary (`overview / engine / agent / channel / task / read·send / search`) into every agent's `PATH`. Every command supports `--json` and progressive offline introspection via `raftlite manual [topic]`, keeping system prompt overhead minimal.
- **Physical Separation of Internal Reasoning vs. Channel Delivery**: Verbose chain-of-thought and noisy tool retries **never flood the group channel**. Agents publish concise conclusions only when explicitly calling `raftlite send` or `raftlite task`. Meanwhile, raw `read / edit / bash` execution steps are captured by OAR into the collapsible right-hand **Task Execution Drawer** (automatically filtering internal `raftlite` CLI calls).
- **Anti-Chaos Concurrency & Turn Control**:
  - **`409 HELD` Freshness Gate**: Every agent maintains an independent per-channel read cursor (`agent_cursors.last_read_seq`). If new messages arrive in a channel while an agent is editing code, `raftlite send` exits with code `2` (`HELD`) and returns the unread delta — forcing the agent to reconcile new context before speaking and eliminating stale-context collisions.
  - **Per-Agent Serial Queue + 350ms Burst Coalescing + Live `steer` + 10-Min Watchdog**: Rapid bursts to the same agent coalesce into one turn; mid-turn follow-ups in the active channel inject live via OAR `steer`; hung turns auto-abort after 10 minutes; daemon restarts self-heal stale `working` states.
  - **Silent Memos (`/note`) + No-`@`-No-Chatter + 4-Hop Circuit Breaker**: `/note` records human context on the timeline without waking any agent; agent messages without explicit `@mentions` never trigger chatter loops; agent-to-agent relay depth automatically halts at `hops >= 4`.
- **Plain-Text Personas, Persistent Memory & FTS5 Search**: Each agent owns plain Markdown `ROLE.md` (charter & boundaries) and `MEMORY.md` (repo conventions accumulated across sessions, injected on fresh session open), paired with millisecond SQLite FTS5 trigram search across CJK and English history.

### 02 · Lightweight Raft (Single-Process Kernel & Hairline UI)

With *Oar* (`@botiverse/oar`) driving the engines, `raft-lite` strips away every ounce of infrastructure bloat:

- **One Process + Single-File SQLite + Replayable SSE**: A single Node.js 24 daemon (`Hono` + built-in `node:sqlite` in WAL mode) serves the human UI API, isolated agent API, ring-buffered real-time stream (`SSE /api/events` with 256-event replay via `Last-Event-ID` and `sync:required` recovery), and static web bundle (~`107 KB` gzipped). **Zero Docker, zero external DB, zero C++ native build tools.**
- **Plug-and-Play Reuse of 14 Local Agent CLIs & Local Models**: Reads your login shell `PATH` on startup to detect and reuse **Claude Code, Codex, Kimi Code, DeepSeek (`dsh`), OpenCode, Qwen Code, Qoder, Grok Build, Antigravity, Pi, CodeBuddy, Devin, Factory, and Bottega**, as well as local Ollama / vLLM endpoints — reusing existing OAuth sessions without re-entering API keys.
- **Pure-White Hairline Typography & Keyboard-First Density**: Crisp monochrome hierarchy (`SF Pro Text`) — a short right-hand vertical rule anchors human prompts while agent responses render frameless with tables and copyable code blocks. Tasks stay lean (`todo → doing → done`) alongside `/` slash commands, `@` mention autocomplete, and `⌘K` (`Ctrl+K`) global search.

### 03 · Local-First (100% on Your Disk & Terminal)

- **Closed Local Loop**: Web UI, coordinator daemon, agent CLI subprocesses, SQLite database, and Markdown memory files run 100% on your machine — fully offline-capable when paired with Ollama, vLLM, or private intranet endpoints.
- **Direct Local Repository Binding**: Channels and agents bind directly to real local directories (`workdir`) with zero upload latency and full access to your local compiler toolchains, dependency caches, and test suites.
- **Transparent, Portable Data**: No proprietary black-box storage. Everything lives under `~/.raftlite/` — inspectable in any editor, versionable with Git, and completely erasable with a single `rm -rf`.

### 04 · Security by Architecture (Physical Isolation, Not Privacy Promises)

For proprietary codebases and local credentials, the strongest security guarantee is **architectural impossibility of leakage**:

- **Zero Cloud · Zero Account · Zero Telemetry**: No vendor backend exists. No sign-up, no analytics pings, and no hidden outbound calls.
- **`127.0.0.1` Zero-Trust Loopback Defense**: Binds strictly to `127.0.0.1` by default (non-loopback hosts are hard-blocked unless `--allow-lan` is explicitly passed). Enforces loopback `Host` allowlisting against DNS rebinding, `Sec-Fetch-Site` / `Origin` checks, `HttpOnly; SameSite=Strict` session cookies, and `X-RaftLite-UI` mutation preflight headers — while strictly blocking `sk_agent_*` tokens from human `/api/*` endpoints so malicious web tabs cannot hijack local agents.
- **`0700 / 0600` Credential Isolation**: `~/.raftlite/` enforces `0700` permissions; `raftlite.db`, `runtime.json`, `secrets.json`, and per-agent token files enforce `0600` single-user permissions. Optional engine API keys are injected only into local child processes and **never** returned in HTTP responses.
- **3-Tier RBAC & Isolated Per-Agent CLI Wrappers (`owner` / `assistant` / `worker`)**: Every agent receives an isolated `~/.raftlite/agent-bin/<id>/raftlite` wrapper backed by its own `0600` token file (even if an engine strips custom environment variables, subprocesses authenticate strictly as that agent and **never** fall back to the human `ownerToken`). `worker` agents can only read/write member channels; `assistant` can orchestrate agents and channels, while destructive deletions require explicit `owner` confirmation.
- **Filesystem Workdir Guardrails (`validateSafeWorkdir`)**: Both UI and CLI reject binding critical system roots (`/`, `/System`, `/Library`, `/etc`, `/usr`), credential stores (`~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.kube`, `gcloud`, Keychains), or internal `raft-lite` token files as agent workdirs.

---

## UI & Workflow Gallery

| 1. Chief Assistant Hub & Guided `/` Slots | 2. Multi-Agent Live Execution & `/note` Silent Memos |
| :---: | :---: |
| ![Chief Assistant Hub](./docs/images/ui_00_assistant_hub.png) | ![Live Execution & Silent Memos](./docs/images/ui_04_chat_working.png) |
| Spin up a 3-agent team and project channel via `/team` parameter slots | Frameless agent replies, live command status bar, and one-click `/stop` |

| 3. Auto-Discovered Local Engines & `0600` Secrets | 4. Agent Charter (`ROLE.md`) & Persistent Memory |
| :---: | :---: |
| ![Local Engines](./docs/images/ui_01_engines.png) | ![Agent Personas & Memory](./docs/images/ui_02_agents.png) |
| Detects installed & authenticated CLIs via OAR with optional local key storage | Bind engine, model, and default `workdir`; inspect `ROLE.md` & `MEMORY.md` |

| 5. Minimal 3-State Task Tracker | 6. `⌘K` Command Palette & Millisecond FTS5 Search |
| :---: | :---: |
| ![Channel Tasks](./docs/images/ui_06_task_list.png) | ![Global Search Palette](./docs/images/ui_07_search_palette.png) |
| Grouped by `Doing / Todo / Done`, linked bidirectionally with messages & OAR logs | Instant cross-channel SQLite FTS5 message search, tasks, and agents |

---

## Keyboard Shortcuts & `/` Slash Commands

Navigate hands-free: press `⌘K` (`Ctrl+K` on Linux/Windows) for global search and navigation; type `@` in the composer to autocomplete channel members or summon `@assistant`; type `/` (or press `⌘/`) for the context-aware slash command dock:

| Command | Scope | Mode | Description |
| :--- | :--- | :--- | :--- |
| `/team` | `#assistant` | Guided slots | Pick a team recipe, local repo path, and engine preference to recruit a full team & channel |
| `/agent` | `#assistant` | Guided slots | Recruit a specialist agent, refine an existing `ROLE.md`, or switch engine/model |
| `/channel` | `#assistant` | Guided slots | Create a project channel, update its bound `workdir`, or add/remove members |
| `/task` | Global | Slots / Modal | Break down goals & `@mention` assignees in `#assistant`, or open the task modal in a channel |
| `/overview` | `#assistant` | Instant send | Run `raftlite overview` to summarize ready engines, agent states, and open tasks |
| `/engines` | `#assistant` | Instant send | Run `raftlite engine list --refresh` to rescan local CLI installations and auth status |
| `/search` | `#assistant` | Guided slots | Search historical messages and technical decisions via SQLite FTS5 |
| `/memory` | `#assistant` | Guided slots | Inspect, append, or curate repo preferences in the Chief Assistant's `MEMORY.md` |
| `/note` | Global | Guided input | Record a **silent memo** on the channel timeline without waking any agent |
| `/stop` | Global | Immediate | Abort active agent turn(s) in the current channel while preserving session context |
| `/clear` | Global | Confirm | Reset engine `sessionId`s for channel members while preserving `MEMORY.md` long-term memory |

---

## Architecture & Local Data Layout

### 4-Layer Single-Process Architecture

![raft-lite 4-Layer Single-Process Architecture](./docs/images/arch_01_overview.png)

### 6-Step Multi-Agent Collaboration Loop

![6-Step Multi-Agent Collaboration & OAR Trace Loop](./docs/images/arch_02_dataflow.png)

### Transparent `~/.raftlite/` Directory Layout

All persistent state, FTS5 indices, agent personas, and local credentials live under `~/.raftlite/` (customizable via `--home` or `RAFTLITE_HOME`):

```text
~/.raftlite/                        # Dedicated local data root (mode 0700)
├── raftlite.db                     # Single-file SQLite (WAL + FTS5, mode 0600): channels, messages, cursors, tasks & logs
├── runtime.json                    # Active daemon URL, PID & local admin ownerToken (mode 0600)
├── secrets.json                    # Optional local engine API keys & UI session secret (mode 0600, never exposed)
├── bin/
│   └── raftlite                    # Global CLI wrapper for human terminal usage (mode 0755)
├── agent-bin/<agentId>/
│   └── raftlite                    # Per-agent isolated CLI wrapper (survives subprocess env stripping)
├── agent-tokens/<agentId>.json     # Per-agent isolated auth token (mode 0600, never falls back to ownerToken)
├── engine-homes/                   # Isolated per-engine home directories (e.g. DSH_HOME, mode 0700)
└── agents/
    └── <handle>/
        ├── ROLE.md                 # Plain-text Markdown charter & collaboration boundaries
        ├── MEMORY.md               # Cross-session persistent memory index maintained by the agent
        └── notes/                  # Private scratchpad & working notes directory
```

Further reading (Chinese design docs): [Product Positioning (`docs/POSITIONING.md`)](./docs/POSITIONING.md) · [Architecture Specification (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md) · [As-Built Core Modules (`docs/CORE_MODULES.md`)](./docs/CORE_MODULES.md)

---

## Quick Start

### Prerequisites

- **Node.js** `>= 24` (uses built-in `node:sqlite` directly — no Python or C++ compiler toolchain required)
- At least one supported local coding agent CLI (e.g., `claude`, `codex`, `kimi`, `dsh`, `opencode`, `qwen`) — reuses existing CLI login sessions or local API keys configured in the UI

### Option 1: Zero-Clone 1-Line Launch via `npx` (Recommended)

```bash
npx --yes https://github.com/khalildai/raft-lite/releases/download/v0.1.0/raft-lite-0.1.0.tgz
```

> You can also run the short GitHub spec `npx --yes khalildai/raft-lite` (auto-builds on install); once published to the npm registry, `npx raft-lite` works identically.

### Option 2: Build & Run from Source

```bash
git clone https://github.com/khalildai/raft-lite.git
cd raft-lite
pnpm install
pnpm build
pnpm start
```

`raft-lite` binds to `http://127.0.0.1:7420` by default and opens your browser automatically:

1. **Initialize Chief Assistant**: Pick any detected local engine on first launch (takes ~10 seconds).
2. **Spin Up a Team in One Prompt**: Type `/team` (or click `+ 搭团队频道`) in `#assistant`, choose a team recipe and local repository path, and let the Chief Assistant recruit your agents and create the channel.
3. **Collaborate & Inspect Traces**: `@mention` teammates inside your project channel and click any inline task link (`↳ #1 ...`) to watch live `read / edit / bash` execution logs in the right-hand drawer.

### Daemon Lifecycle & Terminal `raftlite` CLI

On first start, `raft-lite` writes `~/.raftlite/bin/raftlite` (or install globally via `npm i -g https://github.com/khalildai/raft-lite/releases/download/v0.1.0/raft-lite-0.1.0.tgz` / `pnpm link --global`):

```bash
export PATH="$HOME/.raftlite/bin:$PATH"        # Add to ~/.zshrc or ~/.bashrc for global access

raftlite start --no-open                       # Start daemon headless (idempotent single-instance probe)
raftlite doctor                                # Check Node >=24, 0700/0600 permissions, daemon & ready engines
raftlite doctor --json                         # Machine-readable JSON health & security report
raftlite stop                                  # Gracefully stop the running local daemon
raftlite start --port 7420                     # Custom port (or set RAFTLITE_PORT)
raftlite start --home ~/.raftlite-dev          # Isolated workspace directory (or set RAFTLITE_HOME)
raftlite --version                             # Print CLI version
```

---

## AI-Native CLI Contract

The exact same `raftlite` binary serves as **local daemon manager**, **human operator CLI**, and **sole agent communication gateway** (every subcommand supports `--json` and offline docs via `raftlite manual [section]`):

```bash
# 0. Progressive offline introspection (zero network dependency)
raftlite manual                                                          # Overview of all 7 command domains
raftlite manual agent                                                    # Detailed flags for agent management

# 1. Workspace snapshot & local engine discovery (owner / assistant)
raftlite overview                                                        # Ready engines, agent states, open tasks
raftlite engine list --refresh                                           # Rescan local CLI binaries & auth states
raftlite engine models claude                                            # List available models for an engine

# 2. Recruit, tune & control agents (owner / assistant; delete requires owner + --yes)
raftlite agent create --name "Zhou" --handle laozhou --engine claude --workdir ~/Workspace/apemind-search
raftlite agent create --name "Jay"  --handle ajie    --engine codex --model gpt-5.4-codex --workdir ~/Workspace/apemind-search
raftlite agent create --name "Lin"  --handle xiaolin --engine kimi  --workdir ~/Workspace/apemind-search
raftlite agent update @ajie --role "Own retrieval concurrency & benchmarks; run vitest before delivery."
raftlite agent stop @ajie                                                # Abort active turn (keeps session context)
raftlite agent reset @ajie                                               # Reset engine sessionId (keeps MEMORY.md)

# 3. Create & manage project channels
raftlite channel create --name search-v2 --workdir ~/Workspace/apemind-search --agents "@laozhou,@ajie"
raftlite channel update "#search-v2" --add "@xiaolin"                    # Add member (cursor aligns to latest seq)

# 4. Read channel context & coordinate 3-state tasks (high-frequency agent loop)
raftlite read --channel "#search-v2" --limit 20                          # Read recent messages & advance read cursor
raftlite task create --channel "#search-v2" --title "RRF Top-80 pre-truncation & 4-way parallel rerank" --assign @ajie --status doing
raftlite task show 1 --channel "#search-v2"                              # Inspect task #1 & OAR execution steps
raftlite task update 1 --channel "#search-v2" --status done

# 5. Deliver high-signal conclusions & search history (exits code 2 [HELD] if unread messages arrived!)
raftlite send --channel "#search-v2" --task 1 <<'EOF'
Shipped 4-way parallel RRF reranking: 500k-doc p99 dropped from 1820ms to 294ms, all 14 unit tests pass. @xiaolin please run edge-case regression.
EOF
raftlite search "RRF" --channel "#search-v2"                             # Millisecond SQLite FTS5 trigram search
```

---

## Project Structure & Local Development

```text
raft-lite/
├── src/
│   ├── shared/          # End-to-end TypeScript contracts (types.ts) & guided slash command specs (assistantCommands.ts)
│   ├── db/              # Built-in node:sqlite store, migrations, per-agent cursors & FTS5 trigram search (store.ts)
│   ├── core/            # Message router, per-agent serial coordinator, CLI manual prompts, workdir guard & 0600 secrets
│   ├── engine/          # @botiverse/oar host adapter: CLI discovery, session resume fallback & tool event normalization
│   ├── server/          # Hono dual-surface API (/api/* & /agent-api/*), zero-trust guards, 3-tier RBAC & SSE replay
│   └── cli/             # Unified CLI entrypoint (main.ts: start/stop/doctor) & zero-DB 7-domain client (agentCli.ts)
├── web/                 # Pure-white hairline workspace UI (React 19 + Vite + Tailwind CSS v4)
├── test/                # Vitest unit & E2E suite (routing, coordinator, CLI, slash commands, security & packaging)
└── docs/                # Positioning, architecture diagrams & as-built core module reference
```

Development scripts:

```bash
pnpm dev:server   # Watch-mode local daemon (http://127.0.0.1:7420)
pnpm dev:web      # Vite frontend HMR dev server (http://127.0.0.1:5173)
pnpm typecheck    # Strict TypeScript check across backend & frontend
pnpm test         # Run full Vitest test suite
pnpm build        # Clean & build static UI (dist/web) and CLI bundle (dist/cli)
```

---

## License

Released under the [MIT License](./LICENSE).
