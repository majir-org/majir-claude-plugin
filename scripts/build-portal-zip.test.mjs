import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  OPENAI_MCP_AUTH_EXTENSION,
  OPENAI_ONBOARDING_SKILL_PATH,
  REPO_ROOT,
  buildPortalZip,
  readZipEntries,
  scanMarkdownForClaudeCompliance,
  scanTextForDisallowedTerms,
  validateOpenAiZipEntries,
  verifyAndCollectPlugin,
} from "./build-portal-zip.mjs";

const BUILD_SCRIPT = join(REPO_ROOT, "scripts", "build-portal-zip.mjs");
const TEST_TMP_ROOT = join(REPO_ROOT, "tmp");

let fixtureCounter = 0;

function withTempFixture({ initGit = false } = {}, fn) {
  mkdirSync(TEST_TMP_ROOT, { recursive: true });
  fixtureCounter += 1;
  const fixtureDir = join(
    TEST_TMP_ROOT,
    `portal-zip-fixture-${process.pid}-${Date.now()}-${fixtureCounter}`,
  );
  mkdirSync(fixtureDir, { recursive: true });

  try {
    cpSync(join(REPO_ROOT, "plugin"), join(fixtureDir, "plugin"), { recursive: true });
    cpSync(join(REPO_ROOT, ".gitignore"), join(fixtureDir, ".gitignore"));
    if (initGit) {
      execFileSync("git", ["init", "-q"], { cwd: fixtureDir });
      execFileSync("git", ["config", "user.email", "test@majir.example"], { cwd: fixtureDir });
      execFileSync("git", ["config", "user.name", "Majir Test"], { cwd: fixtureDir });
      execFileSync("git", ["add", "."], { cwd: fixtureDir });
      execFileSync("git", ["commit", "-q", "-m", "init fixture"], { cwd: fixtureDir });
    }
    return fn(fixtureDir);
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
    try { rmdirSync(TEST_TMP_ROOT); } catch {}
  }
}

describe("scanTextForDisallowedTerms", () => {
  it("keeps zero hardcoded 64-hex digests in the public builder script", () => {
    const source = readFileSync(BUILD_SCRIPT, "utf8");
    assert.equal(/[0-9a-f]{64}/i.test(source), false);
  });

  it("matches env-supplied terms case-insensitively on word boundaries without substring false positives", () => {
    assert.deepEqual(scanTextForDisallowedTerms("terracotta and comparable pricing", []), {
      matched: false,
      reason: null,
    });
    assert.deepEqual(
      scanTextForDisallowedTerms("terracotta and comparable pricing", ["era", "ral", "ram", "all"]),
      { matched: false, reason: null },
    );

    const exactHit = scanTextForDisallowedTerms("Compare deals via Acme API", ["acme"]);
    assert.equal(exactHit.matched, true);
    assert.equal(exactHit.reason, "disallowed term from MAJIR_PLUGIN_BANNED_TERMS");
    assert.equal(exactHit.reason.toLowerCase().includes("acme"), false);

    const domainHit = scanTextForDisallowedTerms("Visit https://partner.example/deals", [
      "partner.example",
    ]);
    assert.equal(domainHit.matched, true);

    assert.equal(
      scanTextForDisallowedTerms("Visit https://mypartner.example/deals", ["partner.example"])
        .matched,
      false,
    );
  });
});

describe("git-tracked plugin archiving", () => {
  it("archives only git-tracked files deterministically and fails closed on untracked or ignored plugin files", () => {
    withTempFixture({ initGit: true }, (fixtureDir) => {
      const first = buildPortalZip({ repoRoot: fixtureDir, checkOnly: true, bannedTerms: [] });
      const second = buildPortalZip({ repoRoot: fixtureDir, checkOnly: true, bannedTerms: [] });
      assert.equal(first.ok, true, `expected ok, got errors: ${JSON.stringify(first.errors)}`);
      assert.equal(first.sha256, second.sha256);

      // macOS Finder .DS_Store is ignored cleanly.
      writeFileSync(join(fixtureDir, "plugin", ".DS_Store"), "finder");
      const withDsStore = buildPortalZip({
        repoRoot: fixtureDir,
        checkOnly: true,
        bannedTerms: [],
      });
      assert.equal(withDsStore.ok, true);
      assert.equal(
        withDsStore.files.some((f) => f.path.includes(".DS_Store")),
        false,
      );

      // Untracked file in plugin/ must fail closed.
      const untrackedPath = join(fixtureDir, "plugin", "scratch.md");
      writeFileSync(untrackedPath, "untracked local note");
      const withUntracked = buildPortalZip({
        repoRoot: fixtureDir,
        checkOnly: true,
        bannedTerms: [],
      });
      assert.equal(withUntracked.ok, false);
      assert.ok(
        withUntracked.errors.some((err) => err.includes("plugin/scratch.md") && err.includes("untracked")),
        `expected untracked error, got: ${JSON.stringify(withUntracked.errors)}`,
      );
      rmSync(untrackedPath);

      // Gitignored secret file inside plugin/ must also fail closed and never be archived.
      const envFile = join(fixtureDir, "plugin", ".env");
      writeFileSync(envFile, "SECRET=do-not-package\n");
      const withIgnored = buildPortalZip({
        repoRoot: fixtureDir,
        checkOnly: true,
        bannedTerms: [],
      });
      assert.equal(withIgnored.ok, false);
      assert.ok(
        withIgnored.errors.some((err) => err.includes("plugin/.env")),
        `expected ignored-file error, got: ${JSON.stringify(withIgnored.errors)}`,
      );
      rmSync(envFile);
    });
  });

  it("allows isolated non-git test fixture directories without .git", () => {
    withTempFixture({ initGit: false }, (fixtureDir) => {
      const out = buildPortalZip({ repoRoot: fixtureDir, checkOnly: true, bannedTerms: [] });
      assert.equal(out.ok, true, `expected ok, got errors: ${JSON.stringify(out.errors)}`);
      assert.ok(out.files.length > 0);
    });
  });
});

describe("Claude-pure Git manifests and OpenAI ZIP injection", () => {
  it("forbids extensions and unexpected keys in Git plugin/.mcp.json", () => {
    withTempFixture({ initGit: false }, (fixtureDir) => {
      const mcpPath = join(fixtureDir, "plugin", ".mcp.json");
      const mcp = JSON.parse(readFileSync(mcpPath, "utf8"));
      mcp.mcpServers.majir.extensions = {
        "com.openai": {
          auth: {
            type: "mixed",
            authorizationUrl: "https://mcp.majir.shop/authorize",
            tokenUrl: "https://mcp.majir.shop/token",
            scopes: ["mcp:tools"],
            client: { mode: "cimd" },
          },
        },
      };
      writeFileSync(mcpPath, JSON.stringify(mcp, null, 2));

      const result = verifyAndCollectPlugin(fixtureDir, { bannedTerms: [] });
      assert.equal(result.ok, false);
      assert.ok(
        result.errors.some(
          (err) => err.includes("plugin/.mcp.json") && err.includes('"extensions"'),
        ),
        `expected plugin/.mcp.json extensions error, got: ${JSON.stringify(result.errors)}`,
      );
      assert.equal(
        result.checks.some((check) => check.startsWith("mcp_claude_pure:")),
        false,
      );
    });

    withTempFixture({ initGit: false }, (fixtureDir) => {
      const mcpPath = join(fixtureDir, "plugin", ".mcp.json");
      const mcp = JSON.parse(readFileSync(mcpPath, "utf8"));
      mcp.mcpServers.majir.type = "sse";
      mcp.mcpServers.majir.headers = { Authorization: "Bearer nope" };
      writeFileSync(mcpPath, JSON.stringify(mcp, null, 2));

      const result = verifyAndCollectPlugin(fixtureDir, { bannedTerms: [] });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((err) => err.includes('must be "http"')));
      assert.ok(result.errors.some((err) => err.includes("unexpected keys: headers")));
    });
  });

  it("forbids onboardingSkill, extensions, and auth in Git plugin/.claude-plugin/plugin.json", () => {
    withTempFixture({ initGit: false }, (fixtureDir) => {
      const manifestPath = join(fixtureDir, "plugin", ".claude-plugin", "plugin.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.onboardingSkill = "get-started";
      manifest.extensions = { "com.openai": { onboardingSkill: OPENAI_ONBOARDING_SKILL_PATH } };
      manifest.auth = { type: "mixed" };
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

      const result = verifyAndCollectPlugin(fixtureDir, { bannedTerms: [] });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((err) => err.includes('top-level "onboardingSkill"')));
      assert.ok(result.errors.some((err) => err.includes('not include "extensions"')));
      assert.ok(result.errors.some((err) => err.includes('not include "auth"')));
    });
  });

  it("injects OpenAI extensions only into the built ZIP without mutating plugin/ on disk", () => {
    withTempFixture({ initGit: true }, (fixtureDir) => {
      const mcpPath = join(fixtureDir, "plugin", ".mcp.json");
      const manifestPath = join(fixtureDir, "plugin", ".claude-plugin", "plugin.json");
      const mcpBefore = readFileSync(mcpPath, "utf8");
      const manifestBefore = readFileSync(manifestPath, "utf8");

      const built = buildPortalZip({ repoRoot: fixtureDir, checkOnly: false, bannedTerms: [] });
      assert.equal(built.ok, true, `expected ok, got errors: ${JSON.stringify(built.errors)}`);

      // Disk files under plugin/ must remain byte-for-byte unchanged and Claude-pure.
      assert.equal(readFileSync(mcpPath, "utf8"), mcpBefore);
      assert.equal(readFileSync(manifestPath, "utf8"), manifestBefore);

      // Extract the written ZIP and verify injected OpenAI manifests.
      const zipPath = join(fixtureDir, built.outputPath);
      const unpacked = readZipEntries(readFileSync(zipPath));
      assert.equal(unpacked.ok, true, `expected valid zip, got: ${JSON.stringify(unpacked.errors)}`);

      const entryMap = new Map(unpacked.entries.map((entry) => [entry.name, entry.data]));
      const zippedMcp = JSON.parse(entryMap.get(".mcp.json").toString("utf8"));
      assert.deepEqual(zippedMcp, {
        mcpServers: {
          majir: {
            type: "http",
            url: "https://mcp.majir.shop/mcp",
            extensions: {
              "com.openai": {
                auth: {
                  type: "mixed",
                  authorizationUrl: "https://mcp.majir.shop/authorize",
                  tokenUrl: "https://mcp.majir.shop/token",
                  scopes: ["mcp:tools"],
                  client: { mode: "cimd" },
                },
              },
            },
          },
        },
      });

      const zippedManifest = JSON.parse(entryMap.get(".claude-plugin/plugin.json").toString("utf8"));
      assert.equal("onboardingSkill" in zippedManifest, false);
      assert.deepEqual(zippedManifest.extensions, {
        "com.openai": {
          onboardingSkill: "./skills/get-started/SKILL.md",
        },
      });
      assert.equal(entryMap.has("skills/get-started/SKILL.md"), true);

      // Re-building must remain byte-for-byte deterministic.
      const rebuilt = buildPortalZip({ repoRoot: fixtureDir, checkOnly: true, bannedTerms: [] });
      assert.equal(rebuilt.ok, true);
      assert.equal(rebuilt.sha256, built.sha256);
    });
  });

  it("validates zipped OpenAI manifests and rejects wrong scopes or top-level onboardingSkill", () => {
    const validEntries = [
      {
        name: ".mcp.json",
        data: Buffer.from(
          JSON.stringify({
            mcpServers: {
              majir: {
                type: "http",
                url: "https://mcp.majir.shop/mcp",
                extensions: {
                  "com.openai": {
                    auth: {
                      ...OPENAI_MCP_AUTH_EXTENSION.auth,
                      scopes: ["mcp:tools", "openid", "email"],
                    },
                  },
                },
              },
            },
          }),
        ),
      },
      {
        name: ".claude-plugin/plugin.json",
        data: Buffer.from(
          JSON.stringify({
            name: "majir",
            onboardingSkill: "get-started",
            extensions: { "com.openai": { onboardingSkill: OPENAI_ONBOARDING_SKILL_PATH } },
          }),
        ),
      },
    ];
    const check = validateOpenAiZipEntries(validEntries);
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((err) => err.includes("scopes must match live OAuth metadata")));
    assert.ok(check.errors.some((err) => err.includes('top-level "onboardingSkill"')));
    assert.ok(check.errors.some((err) => err.includes("missing onboarding skill file")));
  });
});

describe("mandatory Claude directory prose compliance", () => {
  it("allows clean plugin markdown including YAML frontmatter and JSON field names", () => {
    const clean = [
      "---",
      "name: example",
      "description: Initial Claude plugin package helper.",
      "---",
      "",
      "# Example",
      "",
      "Use `action.url`, `action.label`, and `for_agent.unknowns` to format product cards.",
      "",
    ].join("\n");
    const result = scanMarkdownForClaudeCompliance(clean);
    assert.equal(result.ok, true, `unexpected violations: ${JSON.stringify(result.violations)}`);
  });

  it("blocks every prohibited prose pattern across shipped plugin markdown", () => {
    const cases = [
      ["install heading", "## Install\n\nFollow these steps."],
      ["indented install heading", "  ## Install\n\nFollow these steps."],
      ["install command", "Run `claude --plugin-dir ./plugin` to load locally."],
      ["slash plugin install", "Run `/plugin install majir@majir` to load it."],
      ["npm install", "Run `npm install majir` first."],
      ["npm ci", "Run `npm ci` first."],
      ["curl command", "Fetch deals with curl -s https://example.com."],
      [".mcp.json path", "Check `.mcp.json` before starting."],
      [".claude-plugin path", "Icons live under `.claude-plugin/icon.png`."],
      [".agents path", "Marketplace metadata lives in `.agents/plugins/marketplace.json`."],
      [".github/ path", "Workflows live in `.github/workflows/security-hygiene.yml`."],
      ["CLI flag", "Pass `--check-only` to verify."],
      ["settings word", "Connect your account in app settings."],
      ["OAuth word", "The server uses OAuth for sign-in."],
      ["Codex word", "Works in Codex marketplaces."],
      ["bare https URL", "Read the policy at https://majirshop.com/privacy."],
      ["bare domain", "Visit claude.ai or mcp.majir.shop/icon.png."],
      ["bare ccTLD domain", "Check example.uk before buying."],
      ["relative markdown link", "See [details](./README.md) for more."],
      ["markdown image placeholder", "Show ![Photo](image_url) when returned."],
      ["empty-alt markdown image placeholder", "Show ![](image_url) when returned."],
      ["angle-bracket placeholder", "Click [Buy at <store>] to continue."],
      ["em dash", "Majir compares prices \u2014 never buys anything."],
    ];

    for (const [label, sample] of cases) {
      const scan = scanMarkdownForClaudeCompliance(sample);
      assert.equal(scan.ok, false, `expected prose violation for ${label}`);
    }
  });

  it("fails buildPortalZip mandatorily when any plugin markdown file violates prose rules", () => {
    withTempFixture({ initGit: false }, (fixtureDir) => {
      const skillPath = join(fixtureDir, "plugin", "skills", "get-started", "SKILL.md");
      const current = readFileSync(skillPath, "utf8");
      writeFileSync(
        skillPath,
        `${current}\nConnect your account in settings using OAuth \u2014 see https://majirshop.com/privacy.\n`,
      );

      const out = buildPortalZip({ repoRoot: fixtureDir, checkOnly: true, bannedTerms: [] });
      assert.equal(out.ok, false);
      assert.ok(out.errors.some((err) => err.includes('restricted word "settings"')));
      assert.ok(out.errors.some((err) => err.includes('restricted word "OAuth"')));
      assert.ok(out.errors.some((err) => err.includes("em dash")));
      assert.ok(out.errors.some((err) => err.includes("bare URL")));
    });
  });
});

describe("--json failure output safety", () => {
  it("never exposes collected entry file contents or Buffer payloads on failure", () => {
    withTempFixture({ initGit: true }, (fixtureDir) => {
      writeFileSync(join(fixtureDir, "plugin", "extra.md"), "untracked file");
      const failed = buildPortalZip({ repoRoot: fixtureDir, checkOnly: true, bannedTerms: [] });
      assert.equal(failed.ok, false);
      assert.equal("entries" in failed, false);
      const serialized = JSON.stringify(failed);
      assert.equal(serialized.includes('"Buffer"'), false);
    });

    const cli = spawnSync(process.execPath, [BUILD_SCRIPT, "--check-only", "--json"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { ...process.env, MAJIR_PLUGIN_BANNED_TERMS: "majir" },
    });
    assert.equal(cli.status, 1, `expected exit 1, stdout: ${cli.stdout}, stderr: ${cli.stderr}`);
    const parsed = JSON.parse(cli.stderr);
    assert.equal(parsed.ok, false);
    assert.equal("entries" in parsed, false);
    assert.ok(Array.isArray(parsed.errors) && parsed.errors.length > 0);
    assert.equal(cli.stderr.includes('"type": "Buffer"'), false);
    assert.equal(cli.stderr.includes("onboardingSkill"), false);
  });
});

describe("repository package verification", () => {
  it("verifies the checked-in plugin directory cleanly", () => {
    const out = buildPortalZip({ repoRoot: REPO_ROOT, checkOnly: true, bannedTerms: [] });
    assert.equal(out.ok, true, `expected ok, got errors: ${JSON.stringify(out.errors)}`);
    assert.equal(out.version, "1.2.0");
    assert.ok(out.files.length >= 9);
  });
});
