import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  REPO_ROOT,
  buildPortalZip,
  scanTextForDisallowedTerms,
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

describe("mixed-auth alignment", () => {
  it("requires mixed auth strictly on plugin/.mcp.json and rejects manifest-only plugin.json fallback", () => {
    withTempFixture({ initGit: false }, (fixtureDir) => {
      const mcpPath = join(fixtureDir, "plugin", ".mcp.json");
      const manifestPath = join(fixtureDir, "plugin", ".claude-plugin", "plugin.json");

      const mcp = JSON.parse(readFileSync(mcpPath, "utf8"));
      delete mcp.mcpServers.majir.extensions;
      writeFileSync(mcpPath, JSON.stringify(mcp, null, 2));

      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.auth = {
        type: "mixed",
        authorizationUrl: "https://mcp.majir.shop/authorize",
        tokenUrl: "https://mcp.majir.shop/token",
      };
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

      const result = verifyAndCollectPlugin(fixtureDir, { bannedTerms: [] });
      assert.equal(result.ok, false);
      assert.ok(
        result.errors.some((err) => err.includes("plugin/.mcp.json") && err.includes("mixed auth")),
        `expected plugin/.mcp.json mixed auth error, got: ${JSON.stringify(result.errors)}`,
      );
    });
  });

  it("rejects non-HTTPS authorizationUrl or tokenUrl in plugin/.mcp.json", () => {
    withTempFixture({ initGit: false }, (fixtureDir) => {
      const mcpPath = join(fixtureDir, "plugin", ".mcp.json");
      const mcp = JSON.parse(readFileSync(mcpPath, "utf8"));
      mcp.mcpServers.majir.extensions["com.openai"].auth.tokenUrl = "http://mcp.majir.shop/token";
      writeFileSync(mcpPath, JSON.stringify(mcp, null, 2));

      const result = verifyAndCollectPlugin(fixtureDir, { bannedTerms: [] });
      assert.equal(result.ok, false);
      assert.ok(result.errors.some((err) => err.includes("tokenUrl")));
      assert.equal(
        result.checks.some((check) => check.startsWith("auth_mode:")),
        false,
      );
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
