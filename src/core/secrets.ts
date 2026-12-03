import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const ENGINE_API_KEY_ENV: Record<string, string> = {
  dsh: "DEEPSEEK_API_KEY",
  claude: "ANTHROPIC_API_KEY",
  codex: "OPENAI_API_KEY",
  kimi: "KIMI_API_KEY",
  opencode: "OPENAI_API_KEY",
  qwen: "DASHSCOPE_API_KEY",
  grok: "XAI_API_KEY",
};

interface SecretsFile {
  engineKeys?: Record<string, string>;
}

/**
 * Stores engine API keys strictly on the local machine (`~/.raftlite/secrets.json`, mode 0600).
 * Keys are never returned over HTTP responses or logged.
 */
export class LocalSecretStore {
  private readonly filePath: string;

  constructor(homeDir: string) {
    mkdirSync(homeDir, { recursive: true });
    this.filePath = join(homeDir, "secrets.json");
  }

  private readAll(): SecretsFile {
    if (!existsSync(this.filePath)) return {};
    try {
      return JSON.parse(readFileSync(this.filePath, "utf8")) as SecretsFile;
    } catch {
      return {};
    }
  }

  private writeAll(data: SecretsFile): void {
    writeFileSync(this.filePath, JSON.stringify(data, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    try {
      chmodSync(this.filePath, 0o600);
    } catch {
      // Ignore on non-POSIX
    }
  }

  setEngineApiKey(engineId: string, apiKey: string | null): void {
    const data = this.readAll();
    const map = { ...(data.engineKeys ?? {}) };
    const trimmed = apiKey?.trim() ?? "";
    if (trimmed) {
      map[engineId] = trimmed;
    } else {
      delete map[engineId];
    }
    this.writeAll({ ...data, engineKeys: map });
  }

  getEngineApiKey(engineId: string): string | null {
    const val = this.readAll().engineKeys?.[engineId];
    return typeof val === "string" && val.trim() ? val.trim() : null;
  }

  hasEngineApiKey(engineId: string): boolean {
    return this.getEngineApiKey(engineId) !== null;
  }

  /**
   * Builds engine-specific environment variables (including isolated DSH_HOME when
   * a custom DEEPSEEK_API_KEY is configured so stale ~/.dsh/.credentials.yaml does not override it).
   */
  buildEngineEnv(engineId: string, homeDir: string): Record<string, string> {
    const key = this.getEngineApiKey(engineId);
    if (!key) return {};
    const envVar = ENGINE_API_KEY_ENV[engineId] ?? `${engineId.toUpperCase()}_API_KEY`;
    const env: Record<string, string> = { [envVar]: key };
    if (engineId === "dsh") {
      const isolatedDshHome = join(homeDir, "engine-homes", "dsh");
      mkdirSync(isolatedDshHome, { recursive: true });
      env.DSH_HOME = isolatedDshHome;
    }
    return env;
  }
}
