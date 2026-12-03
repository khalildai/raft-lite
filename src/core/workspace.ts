import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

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

export function normalizeHandle(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, "").toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return cleaned || `agent-${Date.now().toString(36)}`;
}

export function normalizeChannelName(raw: string): string {
  const cleaned = raw.trim().replace(/^#+/, "").toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_\u4e00-\u9fa5-]/g, "");
  return cleaned || `channel-${Date.now().toString(36)}`;
}

export function agentHomeDir(homeDir: string, handle: string): string {
  return join(homeDir, "agents", handle);
}

export function ensureAgentFiles(homeDir: string, handle: string, name: string, rolePrompt?: string): void {
  const dir = agentHomeDir(homeDir, handle);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(dir, "notes"), { recursive: true });

  const rolePath = join(dir, "ROLE.md");
  if (rolePrompt !== undefined) {
    writeFileSync(rolePath, rolePrompt.trim() + "\n", "utf8");
  } else if (!existsSync(rolePath)) {
    writeFileSync(
      rolePath,
      `你是 ${name} (@${handle})。\n- 围绕自己的职责直接解决问题，回复简短清晰。\n- 涉及实际修改或验证工作时，先认领或创建任务再动手。\n`,
      "utf8",
    );
  }

  const memPath = join(dir, "MEMORY.md");
  if (!existsSync(memPath)) {
    writeFileSync(
      memPath,
      `# ${name} 持久记忆索引\n\n## 项目约定\n- 暂无记录。\n\n## 近期经验\n- 暂无记录。\n`,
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

/**
 * Writes `<homeDir>/bin/raftlite` wrapper script so child agent processes can run `raftlite ...` directly.
 * Supports both compiled JS (`dist/cli/main.js`) and direct Node 24 TypeScript (`src/cli/main.ts`).
 */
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

export function ensureDir(dirPath: string): string {
  const full = expandPath(dirPath);
  mkdirSync(dirname(full), { recursive: true });
  mkdirSync(full, { recursive: true });
  return full;
}
