import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("npm / npx packaging & CLI entrypoint", () => {
  it("configures package.json for 1-line npx execution and lean tarball whitelist", () => {
    const pkg = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as {
      name: string;
      version: string;
      private?: boolean;
      bin?: Record<string, string>;
      files?: string[];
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
  });

  it("supports --version, -v, and --help on the main CLI entrypoint", () => {
    const pkg = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as {
      version: string;
    };
    const cliEntry = resolve(repoRoot, "src/cli/main.ts");

    for (const flag of ["--version", "-v", "version"]) {
      const res = spawnSync(process.execPath, [cliEntry, flag], {
        cwd: repoRoot,
        encoding: "utf8",
      });
      expect(res.status).toBe(0);
      expect(res.stdout.trim()).toBe(pkg.version);
    }

    const helpRes = spawnSync(process.execPath, [cliEntry, "--help"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(helpRes.status).toBe(0);
    expect(helpRes.stdout).toContain("raftlite --version");
    expect(helpRes.stdout).toContain("raftlite doctor");
  });

  it("ensures relative file links, heading anchors, and language switchers in README.md and README.en.md resolve cleanly", () => {
    const zhReadme = readFileSync(resolve(repoRoot, "README.md"), "utf8");
    const enReadme = readFileSync(resolve(repoRoot, "README.en.md"), "utf8");

    expect(zhReadme).toContain("[English](./README.en.md)");
    expect(enReadme).toContain("[简体中文](./README.md)");
    expect(zhReadme).toContain("./docs/images/hero_demo.gif");
    expect(enReadme).toContain("./docs/images/hero_demo.gif");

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
