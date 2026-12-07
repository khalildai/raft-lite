import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("npm / npx packaging & CLI entrypoint", () => {
  it("configures package.json for 1-line npx execution (both tarball and github shorthand) and lean tarball whitelist", () => {
    const pkg = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as {
      name: string;
      version: string;
      private?: boolean;
      bin?: Record<string, string>;
      files?: string[];
      scripts?: Record<string, string>;
      publishConfig?: { registry?: string; access?: string };
    };

    expect(pkg.private).toBeUndefined();
    expect(pkg.name).toBe("raft-lite");
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(pkg.bin?.["raft-lite"]).toBe("./dist/cli/main.js");
    expect(pkg.bin?.raftlite).toBe("./dist/cli/main.js");
    expect(pkg.files).toEqual(
      expect.arrayContaining(["dist", "!dist/**/*.map", "README.md", "README.en.md", "LICENSE"]),
    );
    expect(pkg.files?.some((entry) => entry.startsWith("docs"))).toBe(false);
    expect(pkg.files?.some((entry) => entry.startsWith("prototypes"))).toBe(false);
    expect(pkg.publishConfig?.registry).toBe("https://registry.npmjs.org/");

    // Ensure build/prepack/prepare do not hardcode pnpm so npm-only `npx khalildai/raft-lite` succeeds
    expect(pkg.scripts?.prepare).toBeTruthy();
    expect(pkg.scripts?.prepack).toBe("npm run build");
    expect(pkg.scripts?.build).not.toContain("pnpm ");
    expect(pkg.scripts?.prepare).not.toContain("pnpm ");
  });

  it("supports --version, -v, -V, and side-effect-free --help across start/stop/doctor", () => {
    const pkg = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as {
      version: string;
    };
    const cliEntry = resolve(repoRoot, "src/cli/main.ts");

    for (const flag of ["--version", "-v", "-V", "version"]) {
      const res = spawnSync(process.execPath, [cliEntry, flag], {
        cwd: repoRoot,
        encoding: "utf8",
      });
      expect(res.status).toBe(0);
      expect(res.stdout.trim()).toBe(pkg.version);
    }

    const isolatedHome = mkdtempSync(resolve(tmpdir(), "raftlite-help-test-"));
    try {
      for (const helpArgs of [
        ["--help"],
        ["start", "--help"],
        ["stop", "--help"],
        ["doctor", "--help"],
        ["--port", "7420", "-h"],
      ]) {
        const helpRes = spawnSync(process.execPath, [cliEntry, ...helpArgs], {
          cwd: repoRoot,
          env: { ...process.env, RAFTLITE_HOME: isolatedHome },
          encoding: "utf8",
        });
        expect(helpRes.status).toBe(0);
        expect(helpRes.stdout).toContain("raftlite --version");
        expect(helpRes.stdout).toContain("raftlite doctor");
      }
      // Verify `start --help` did NOT initialize the database or start the daemon
      expect(existsSync(resolve(isolatedHome, "raftlite.db"))).toBe(false);
      expect(existsSync(resolve(isolatedHome, "runtime.json"))).toBe(false);
    } finally {
      rmSync(isolatedHome, { recursive: true, force: true });
    }
  });

  it("fails gracefully with a friendly upgrade hint on Node < 24 and rejects invalid --port", () => {
    const cliEntry = resolve(repoRoot, "src/cli/main.ts");

    const oldNodeRes = spawnSync(process.execPath, [cliEntry, "start", "--no-open"], {
      cwd: repoRoot,
      env: { ...process.env, RAFTLITE_TEST_NODE_VERSION: "20.12.2" },
      encoding: "utf8",
    });
    expect(oldNodeRes.status).toBe(1);
    expect(oldNodeRes.stderr).toContain("Node.js >= 24");
    expect(oldNodeRes.stderr).toContain("v20.12.2");

    const badPortRes = spawnSync(process.execPath, [cliEntry, "start", "--port", "not-a-port"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(badPortRes.status).toBe(1);
    expect(badPortRes.stderr).toContain("1–65535");
  });

  it("ensures relative file links, heading anchors, demo media, and language switchers in README.md and README.en.md resolve cleanly", () => {
    const zhReadme = readFileSync(resolve(repoRoot, "README.md"), "utf8");
    const enReadme = readFileSync(resolve(repoRoot, "README.en.md"), "utf8");

    expect(zhReadme).toContain("[English](./README.en.md)");
    expect(enReadme).toContain("[简体中文](./README.md)");
    expect(zhReadme).toContain("./docs/images/hero_demo.gif");
    expect(enReadme).toContain("./docs/images/hero_demo.gif");
    expect(zhReadme).toContain("raft-lite-demo.mp4");
    expect(enReadme).toContain("raft-lite-demo.mp4");
    expect(zhReadme).toContain("npx --yes khalildai/raft-lite");
    expect(enReadme).toContain("npx --yes khalildai/raft-lite");

    const githubSlugify = (heading: string): string =>
      heading
        .trim()
        .toLowerCase()
        .replace(/`([^`]*)`/g, "$1")
        .replace(/[^\p{L}\p{N}\s-]/gu, "")
        .replace(/\s/g, "-");

    for (const [docName, content] of [
      ["README.md", zhReadme],
      ["README.en.md", enReadme],
    ] as const) {
      const relativeLinkRegex = /\]\((\.\/[^)#\s]+)(?:#[^)\s]*)?\)/g;
      let match: RegExpExecArray | null;
      while ((match = relativeLinkRegex.exec(content)) !== null) {
        const relTarget = match[1]!;
        const resolved = resolve(repoRoot, relTarget);
        expect(existsSync(resolved), `${docName} broken relative link: ${relTarget}`).toBe(true);
      }

      const slugs = new Set<string>();
      for (const line of content.split("\n")) {
        const hm = /^(#{1,6})\s+(.+)$/.exec(line);
        if (hm) {
          slugs.add(githubSlugify(hm[2]!));
        }
      }

      const anchorRegex = /\]\(#([^)\s]+)\)/g;
      while ((match = anchorRegex.exec(content)) !== null) {
        const rawAnchor = decodeURIComponent(match[1]!);
        expect(slugs.has(rawAnchor), `${docName} broken anchor: #${rawAnchor}`).toBe(true);
      }
    }
  });
});
