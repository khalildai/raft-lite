import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

export function resolveHomeDir(override?: string): string {
  const raw = override || process.env.RAFTLITE_HOME || join(homedir(), ".raftlite");
  return expandPath(raw);
}

export function expandPath(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  return resolve(trimmed);
}

const BLOCKED_SYSTEM_PATHS = new Set([
  "/",
  "/System",
  "/Library",
  "/etc",
  "/private/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/var/root",
]);

function isSubPathOrEqual(candidate: string, targetRoot: string): boolean {
  const normCandidate = resolve(candidate);
  const normRoot = resolve(targetRoot);
  return normCandidate === normRoot || normCandidate.startsWith(normRoot + sep);
}

/**
 * Hardware-level local path safety boundary: prevents accidentally binding `/` or sensitive
 * credential stores (`~/.ssh`, `~/.aws`, `~/.gnupg`, Keychains) as an agent or channel workdir.
 */
export function validateSafeWorkdir(
  rawPath: string,
  raftliteHomeOverride?: string,
): { ok: true; path: string } | { ok: false; error: string; hint: string } {
  if (!rawPath || !rawPath.trim()) {
    return {
      ok: false,
      error: "工作目录路径不能为空。",
      hint: "请提供一个具体的本地项目目录路径，例如 ~/Workspace/my-project。",
    };
  }
  const full = expandPath(rawPath);
  if (BLOCKED_SYSTEM_PATHS.has(full)) {
    return {
      ok: false,
      error: `安全拦截：禁止将系统敏感根目录 "${full}" 设为工作目录。`,
      hint: "请指定具体的项目子目录（如 ~/Workspace/my-project），避免暴露整机系统文件。",
    };
  }

  const home = homedir();
  const raftHome = resolveHomeDir(raftliteHomeOverride);
  const sensitiveInternalPaths = [
    join(raftHome, "agent-tokens"),
    join(raftHome, "engine-homes"),
    join(raftHome, "secrets.json"),
    join(raftHome, "runtime.json"),
    join(raftHome, "raftlite.db"),
  ];
  for (const internalPath of sensitiveInternalPaths) {
    if (isSubPathOrEqual(full, internalPath)) {
      return {
        ok: false,
        error: `安全拦截：禁止将 raft-lite 内部凭证与令牌路径 "${full}" 设为工作目录。`,
        hint: "请改用你的业务代码仓库目录，或使用 ~/.raftlite/agents/<handle> 专属目录。",
      };
    }
  }

  const sensitiveUserDirs = [
    join(home, ".ssh"),
    join(home, ".gnupg"),
    join(home, ".aws"),
    join(home, ".kube"),
    join(home, ".config", "gcloud"),
    join(home, "Library", "Keychains"),
  ];
  for (const sens of sensitiveUserDirs) {
    if (isSubPathOrEqual(full, sens)) {
      return {
        ok: false,
        error: `安全拦截：禁止将本地密钥凭证目录 "${full}" 设为 Agent 工作目录。`,
        hint: "请改用代码仓库目录或 ~/.raftlite/agents 下的专属工作空间目录。",
      };
    }
  }

  return { ok: true, path: full };
}

export function normalizeHandle(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return cleaned || `agent-${Date.now().toString(36)}`;
}

export function normalizeChannelName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_\u4e00-\u9fa5-]/g, "");
  return cleaned || `channel-${Date.now().toString(36)}`;
}

export function agentHomeDir(homeDir: string, handle: string): string {
  return join(homeDir, "agents", handle);
}

export function ensureAgentFiles(
  homeDir: string,
  handle: string,
  name: string,
  rolePrompt?: string,
  isAssistant = false,
): void {
  const dir = agentHomeDir(homeDir, handle);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(dir, "notes"), { recursive: true });

  const rolePath = join(dir, "ROLE.md");
  if (rolePrompt !== undefined) {
    writeFileSync(rolePath, rolePrompt.trim() + "\n", "utf8");
  } else if (!existsSync(rolePath)) {
    const defaultRole = isAssistant
      ? [
          `你是 "${name}" (@${handle})，本工作台的全局主助手（参谋长与团队管家）。`,
          `- 协助用户盘点本机可用引擎、招募配置不同职责的 Agent、按项目创建频道并拉人入群、拆解并指派任务、巡检各频道进度。`,
          `- 新建 Agent 前先执行 \`raftlite engine list\` 确认本机真实已就绪的引擎与模型，为每位队友编写清晰具体的职责准则。`,
          `- 回复保持极简直接；涉及删除 Agent 或删除频道等不可逆操作时，必须先向用户确认。`,
        ].join("\n")
      : [
          `你是 ${name} (@${handle})。`,
          `- 围绕自己的职责直接解决问题，回复简短清晰。`,
          `- 涉及实际修改或验证工作时，先认领或创建任务再动手。`,
        ].join("\n");
    writeFileSync(rolePath, defaultRole + "\n", "utf8");
  }

  const memPath = join(dir, "MEMORY.md");
  if (!existsSync(memPath)) {
    writeFileSync(
      memPath,
      isAssistant
        ? `# ${name} 全局记忆索引\n\n## 用户偏好与常用目录\n- 暂无记录。\n\n## 团队编组经验\n- 暂无记录。\n`
        : `# ${name} 持久记忆索引\n\n## 项目约定\n- 暂无记录。\n\n## 近期经验\n- 暂无记录。\n`,
      "utf8",
    );
  }
}

export function readAgentRole(homeDir: string, handle: string): string {
  const p = join(agentHomeDir(homeDir, handle), "ROLE.md");
  return existsSync(p) ? readFileSync(p, "utf8").trim() : "";
}

export function writeAgentRole(homeDir: string, handle: string, rolePrompt: string): void {
  const dir = agentHomeDir(homeDir, handle);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "ROLE.md"), rolePrompt.trim() + "\n", "utf8");
}

export function readAgentMemory(homeDir: string, handle: string, maxChars = 16384): string {
  const p = join(agentHomeDir(homeDir, handle), "MEMORY.md");
  if (!existsSync(p)) return "";
  const raw = readFileSync(p, "utf8").trim();
  return raw.length > maxChars ? raw.slice(0, maxChars) + "\n...(truncated)" : raw;
}

export interface RuntimeConnectionInfo {
  url: string;
  ownerToken: string;
  pid: number;
  startedAt: number;
}

export function writeRuntimeInfo(homeDir: string, info: RuntimeConnectionInfo): void {
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(homeDir, 0o700);
  } catch {
    // Ignore on platforms without POSIX chmod
  }
  const file = join(homeDir, "runtime.json");
  writeFileSync(file, JSON.stringify(info, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod
  }
}

export function removeRuntimeInfo(homeDir?: string, expectedPid?: number): void {
  const dir = resolveHomeDir(homeDir);
  const file = join(dir, "runtime.json");
  if (!existsSync(file)) return;
  if (expectedPid !== undefined) {
    const cur = readRuntimeInfo(dir);
    if (cur && cur.pid && cur.pid !== expectedPid) {
      return;
    }
  }
  try {
    rmSync(file, { force: true });
  } catch {
    // Ignore
  }
}

export function readRuntimeInfo(homeDir?: string): RuntimeConnectionInfo | null {
  const dir = resolveHomeDir(homeDir);
  const file = join(dir, "runtime.json");
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<RuntimeConnectionInfo>;
    if (typeof parsed.url === "string" && typeof parsed.ownerToken === "string") {
      return {
        url: parsed.url,
        ownerToken: parsed.ownerToken,
        pid: Number(parsed.pid ?? 0),
        startedAt: Number(parsed.startedAt ?? 0),
      };
    }
  } catch {
    // Ignore malformed runtime.json
  }
  return null;
}

export function ensureCliBinDir(homeDir: string, cliEntryPath: string): string {
  const binDir = join(homeDir, "bin");
  mkdirSync(binDir, { recursive: true });
  const wrapperPath = join(binDir, "raftlite");
  const script = [
    "#!/usr/bin/env sh",
    `exec "${process.execPath}" "${resolve(cliEntryPath)}" "$@"`,
    "",
  ].join("\n");
  writeFileSync(wrapperPath, script, "utf8");
  chmodSync(wrapperPath, 0o755);
  return binDir;
}

export interface AgentCliAuthInfo {
  agentId: string;
  url: string;
  token: string;
}

/**
 * Creates a per-agent CLI wrapper (`~/.raftlite/agent-bin/<agentId>/raftlite`) backed by a `0600`
 * auth file (`~/.raftlite/agent-tokens/<agentId>.json`). This guarantees that even when an engine
 * (such as DeepSeek Harness `dsh`) strips custom `RAFTLITE_*` environment variables inside its
 * shell subprocesses, `raftlite` still authenticates strictly as that specific Agent and never
 * falls back to `runtime.json`'s human `ownerToken`.
 */
export function writeAgentCliWrapper(
  homeDir: string,
  cliEntryPath: string,
  auth: AgentCliAuthInfo,
): { binDir: string; wrapperPath: string; authFilePath: string } {
  const safeId = auth.agentId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const tokensDir = join(homeDir, "agent-tokens");
  mkdirSync(tokensDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(tokensDir, 0o700);
  } catch {
    // Ignore on platforms without POSIX chmod
  }

  const authFilePath = join(tokensDir, `${safeId}.json`);
  writeFileSync(authFilePath, JSON.stringify(auth, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    chmodSync(authFilePath, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod
  }

  const binDir = join(homeDir, "agent-bin", safeId);
  mkdirSync(binDir, { recursive: true, mode: 0o700 });
  const wrapperPath = join(binDir, "raftlite");
  const escDouble = (s: string) => s.replace(/(["\\$`])/g, "\\$1");
  const script = [
    "#!/usr/bin/env sh",
    `RAFTLITE_AGENT_AUTH_FILE="${escDouble(authFilePath)}" exec "${escDouble(process.execPath)}" "${escDouble(resolve(cliEntryPath))}" "$@"`,
    "",
  ].join("\n");
  writeFileSync(wrapperPath, script, { encoding: "utf8", mode: 0o755 });
  chmodSync(wrapperPath, 0o755);
  return { binDir, wrapperPath, authFilePath };
}

export function readAgentCliAuthInfo(authFilePath: string): AgentCliAuthInfo | null {
  if (!authFilePath || !existsSync(authFilePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(authFilePath, "utf8")) as Partial<AgentCliAuthInfo>;
    if (
      typeof parsed.agentId === "string" &&
      typeof parsed.url === "string" &&
      typeof parsed.token === "string"
    ) {
      return {
        agentId: parsed.agentId,
        url: parsed.url,
        token: parsed.token,
      };
    }
  } catch {
    // Ignore malformed auth file
  }
  return null;
}

export function ensureDir(dirPath: string): string {
  const full = expandPath(dirPath);
  mkdirSync(dirname(full), { recursive: true });
  mkdirSync(full, { recursive: true });
  return full;
}
