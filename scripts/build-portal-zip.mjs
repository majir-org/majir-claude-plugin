/**
 * Repeatable OpenAI portal ZIP builder and Claude-pure pre-packaging verifier
 * for the Majir plugin.
 *
 * Enforces strict Claude-pure manifests in Git (`plugin/.mcp.json` and
 * `plugin/.claude-plugin/plugin.json`), mandatory Claude directory prose
 * compliance across all `plugin/*.md` files, manifest/changelog sync,
 * transparent 512x512 RGBA icon verification, and optional env-var banned-term
 * checks. Injects OpenAI `extensions["com.openai"]` metadata ONLY into the
 * generated deterministic ZIP archive at `dist/majir-plugin-v<version>.zip`
 * (never mutating `plugin/` on disk) and validates the zipped OpenAI manifests.
 *
 * Usage:
 *   node scripts/build-portal-zip.mjs [--check-only|--dry-run] [--json]
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync, inflateRawSync, inflateSync } from "node:zlib";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
export const REPO_ROOT = resolve(__dirname, "..");

export const CLAUDE_PURE_MCP_URL = "https://mcp.majir.shop/mcp";
export const OPENAI_ONBOARDING_SKILL_PATH = "./skills/get-started/SKILL.md";
export const OPENAI_MCP_AUTH_EXTENSION = Object.freeze({
  auth: Object.freeze({
    type: "mixed",
    authorizationUrl: "https://mcp.majir.shop/authorize",
    tokenUrl: "https://mcp.majir.shop/token",
    scopes: Object.freeze(["mcp:tools"]),
    client: Object.freeze({
      mode: "cimd",
    }),
  }),
});

const ALLOWED_PLUGIN_EXACT = new Set(["LICENSE"]);
const ALLOWED_PLUGIN_EXTS = new Set([".md", ".json", ".yml", ".yaml", ".png"]);
const TEXT_EXTS = new Set([".md", ".json", ".yml", ".yaml", ".txt"]);
const IGNORED_OS_ENTRIES = new Set([".DS_Store", "__MACOSX"]);
const RETIRED_REFERENCES = ["propose_best_move", "majir-savings", "majir-redemption"];

const CLAUDE_MARKDOWN_COMPLIANCE_RULES = [
  {
    id: "install_heading",
    description: "install section heading",
    pattern: /^[ \t]*#{1,6}\s+install(?:ation|ing)?\b/im,
  },
  {
    id: "install_command",
    description: "install or shell command",
    pattern:
      /\b(?:claude\s+(?:--[a-z0-9-]+|install\b|plugin\s+(?:install|add|remove|uninstall|update|enable|disable|list|marketplace)\b|mcp\s+(?:add|remove|list|get|serve)\b)|(?:npm|pnpm|yarn|bun|pip3?|uv|brew|apt(?:-get)?|cargo|docker|git)\s+(?:install|ci|i|add|run|exec|dlx|clone|pull|build)\b|(?:npx|uvx)\s+[a-z0-9@._/-]+|(?:curl|wget|chmod|sudo)\b|(?:node|python3?)\s+(?:-[ec]\b|-m\s+pip\b|\S+\.(?:m?js|cjs|py)\b))|(?:^|[\s`"'(\[])(?:(?:bash|sh|zsh)\s+(?:-[a-z]+|\S+\.sh\b)|\/(?:plugin\s+(?:install|add|remove|uninstall|update|enable|disable|list|marketplace)\b|mcp\s+(?:add|remove|list|get|serve)\b|install\b))/im,
  },
  {
    id: "forbidden_path_mcp_json",
    description: "forbidden path .mcp.json",
    pattern: /(?:^|[^\w])\.mcp\.json\b/i,
  },
  {
    id: "forbidden_path_claude_plugin",
    description: "forbidden path .claude-plugin",
    pattern: /(?:^|[^\w])\.claude-plugin(?:\b|\/)/i,
  },
  {
    id: "forbidden_path_agents",
    description: "forbidden path .agents",
    pattern: /(?:^|[^\w])\.agents(?:\b|\/)/i,
  },
  {
    id: "forbidden_path_github",
    description: "forbidden path .github/",
    pattern: /(?:^|[^\w])\.github(?:\/|\b)/i,
  },
  {
    id: "cli_flag",
    description: "CLI flag (--...)",
    pattern: /(?:^|[\s`"'(\[])--[a-z0-9][a-z0-9-]*/im,
  },
  {
    id: "restricted_word_settings",
    description: 'restricted word "settings"',
    pattern: /\bsettings\b/i,
  },
  {
    id: "restricted_word_oauth",
    description: 'restricted word "OAuth"',
    pattern: /\boauth2?\b/i,
  },
  {
    id: "restricted_word_codex",
    description: 'restricted word "Codex"',
    pattern: /\bcodex\b/i,
  },
  {
    id: "bare_url",
    description: "bare URL or web address",
    pattern:
      /https?:\/\/\S+|\bwww\.[a-z0-9-]+\.[a-z]{2,}\b|(?:^|[^\w.-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|org|net|gov|edu|shop|dev|app|info|biz|xyz|[a-z]{2})\b(?:\/[^\s`'"<>)]*)?/i,
  },
  {
    id: "markdown_placeholder",
    description: "Markdown link or relative placeholder",
    pattern:
      /!?\[[^\]\n]*\]\([^)\n]*\)|\[[^\]\n]*<[^>\n]+>[^\]\n]*\]|(?:^|[\s`"'(\[])\.\.?\/[^\s`'")\]]+/,
  },
  {
    id: "em_dash",
    description: "em dash (U+2014)",
    pattern: /\u2014/,
  },
];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidHttpsUrl(value) {
  if (typeof value !== "string" || !value.startsWith("https://")) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function isIgnoredOsRelPath(relPath) {
  return relPath.split("/").some((segment) => IGNORED_OS_ENTRIES.has(segment));
}

export function scanMarkdownForClaudeCompliance(text) {
  const violations = [];
  for (const rule of CLAUDE_MARKDOWN_COMPLIANCE_RULES) {
    const match = rule.pattern.exec(text);
    if (match) {
      violations.push({
        id: rule.id,
        description: rule.description,
        sample: match[0].trim(),
      });
    }
  }
  return {
    ok: violations.length === 0,
    violations,
  };
}

export function parseBannedTermsEnv(envValue = process.env.MAJIR_PLUGIN_BANNED_TERMS ?? "") {
  if (typeof envValue !== "string") {
    return [];
  }
  return envValue
    .split(",")
    .map((term) => term.trim())
    .filter(Boolean);
}

export function scanTextForDisallowedTerms(text, extraTerms = []) {
  for (const rawTerm of extraTerms) {
    const normalized = typeof rawTerm === "string" ? rawTerm.trim() : "";
    if (!normalized) continue;
    const escaped = escapeRegExp(normalized);
    const leading = /^\w/.test(normalized) ? "\\b" : "(?:^|\\W)";
    const trailing = /\w$/.test(normalized) ? "\\b" : "(?=$|\\W)";
    const pattern = new RegExp(`${leading}${escaped}${trailing}`, "i");
    if (pattern.test(text)) {
      return { matched: true, reason: "disallowed term from MAJIR_PLUGIN_BANNED_TERMS" };
    }
  }
  return { matched: false, reason: null };
}

export function verifyPngIcon(iconBuffer) {
  const errors = [];
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (iconBuffer.length < 33 || !iconBuffer.subarray(0, 8).equals(pngSig)) {
    return { ok: false, errors: ["icon.png does not have a valid PNG signature"] };
  }

  let offset = 8;
  let ihdr = null;
  let hasBkgd = false;
  let hasIend = false;
  const idatChunks = [];

  while (offset + 12 <= iconBuffer.length) {
    const length = iconBuffer.readUInt32BE(offset);
    const type = iconBuffer.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > iconBuffer.length) {
      errors.push(`icon.png chunk ${type} is truncated`);
      break;
    }
    const chunkData = iconBuffer.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      if (length !== 13) {
        errors.push(`icon.png IHDR chunk must be 13 bytes (got ${length})`);
      } else {
        ihdr = {
          width: chunkData.readUInt32BE(0),
          height: chunkData.readUInt32BE(4),
          bitDepth: chunkData[8],
          colorType: chunkData[9],
          compression: chunkData[10],
          filter: chunkData[11],
          interlace: chunkData[12],
        };
      }
    } else if (type === "bKGD") {
      hasBkgd = true;
    } else if (type === "IDAT") {
      idatChunks.push(chunkData);
    } else if (type === "IEND") {
      hasIend = true;
      break;
    }
    offset = dataEnd + 4;
  }

  if (!ihdr) {
    errors.push("icon.png is missing an IHDR chunk");
    return { ok: false, errors };
  }
  if (!hasIend) errors.push("icon.png is missing an IEND chunk");
  if (ihdr.width !== 512 || ihdr.height !== 512) {
    errors.push(`icon.png must be 512x512 (got ${ihdr.width}x${ihdr.height})`);
  }
  if (ihdr.colorType !== 6) {
    errors.push(`icon.png must use RGBA transparency colorType 6 (got ${ihdr.colorType})`);
  }
  if (ihdr.bitDepth !== 8) {
    errors.push(`icon.png must use 8-bit channels (got ${ihdr.bitDepth})`);
  }
  if (ihdr.interlace !== 0) {
    errors.push(`icon.png must be non-interlaced (got ${ihdr.interlace})`);
  }
  if (hasBkgd) {
    errors.push("icon.png must not include an opaque bKGD background chunk");
  }

  let topLeftRgba = null;
  if (idatChunks.length === 0) {
    errors.push("icon.png has no IDAT image data");
  } else if (errors.length === 0) {
    try {
      const raw = inflateSync(Buffer.concat(idatChunks));
      const stride = 1 + ihdr.width * 4;
      if (raw.length < stride) {
        errors.push(`icon.png decompressed data is too short (${raw.length} bytes)`);
      } else {
        const filterByte = raw[0];
        if (filterByte > 4) {
          errors.push(`icon.png has invalid first scanline filter byte (${filterByte})`);
        } else {
          // For pixel (0, 0), left/above/upper-left predictors are all zero under
          // every PNG filter type (0..4), so bytes 1..4 are the exact RGBA values.
          topLeftRgba = [raw[1], raw[2], raw[3], raw[4]];
          if (topLeftRgba[3] !== 0) {
            errors.push(
              `icon.png top-left pixel must be transparent (alpha 0, got ${topLeftRgba[3]})`,
            );
          }
        }
      }
    } catch (error) {
      errors.push(
        `icon.png IDAT inflation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    metadata: ihdr ? { ...ihdr, hasBkgd, topLeftRgba } : null,
  };
}

function walkPluginFiles(rootDir) {
  const files = [];
  const errors = [];

  function visit(absDir, relDir) {
    const entries = readdirSync(absDir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of entries) {
      if (IGNORED_OS_ENTRIES.has(name)) continue;
      const absPath = join(absDir, name);
      const relPath = relDir ? posix.join(relDir, name) : name;
      const lst = lstatSync(absPath);

      if (lst.isSymbolicLink()) {
        errors.push(`plugin/${relPath}: symlinks are not allowed`);
        continue;
      }
      if (lst.isDirectory()) {
        if (name === "scripts") {
          errors.push(`plugin/${relPath}: scripts directory is not allowed inside plugin/`);
        }
        visit(absPath, relPath);
        continue;
      }
      if (!lst.isFile()) {
        errors.push(`plugin/${relPath}: unsupported filesystem entry`);
        continue;
      }
      files.push({ absPath, relPath, stat: lst });
    }
  }

  visit(rootDir, "");
  return { files, errors };
}

function collectGitTrackedPluginFiles(repoRoot, pluginDir) {
  const files = [];
  const errors = [];

  let stagedRaw;
  try {
    stagedRaw = execFileSync("git", ["ls-files", "--stage", "-z", "--", "plugin/"], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch (error) {
    errors.push(
      `git ls-files failed for plugin/: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { files, errors };
  }

  let othersRaw;
  try {
    othersRaw = execFileSync("git", ["ls-files", "--others", "-z", "--", "plugin/"], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    });
  } catch (error) {
    errors.push(
      `git ls-files --others failed for plugin/: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { files, errors };
  }

  const untrackedEntries = othersRaw
    .split("\0")
    .filter(Boolean)
    .map((entry) => (entry.startsWith("plugin/") ? entry.slice("plugin/".length) : entry))
    .filter((relPath) => !isIgnoredOsRelPath(relPath))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  for (const relPath of untrackedEntries) {
    errors.push(
      `plugin/${relPath}: untracked or ignored file inside plugin/ is not allowed when building from a git worktree`,
    );
  }

  const seenPaths = new Set();
  const records = stagedRaw.split("\0").filter(Boolean);
  for (const record of records) {
    const tabIdx = record.indexOf("\t");
    if (tabIdx === -1) continue;
    const meta = record.slice(0, tabIdx);
    const gitPath = record.slice(tabIdx + 1);
    if (!gitPath.startsWith("plugin/")) continue;
    const relPath = gitPath.slice("plugin/".length);
    if (!relPath || isIgnoredOsRelPath(relPath)) continue;

    const [mode, , stage] = meta.split(" ");
    if (stage !== "0") {
      if (!seenPaths.has(relPath)) {
        errors.push(`plugin/${relPath}: unresolved git index conflict (stage ${stage})`);
        seenPaths.add(relPath);
      }
      continue;
    }
    if (seenPaths.has(relPath)) continue;
    seenPaths.add(relPath);

    if (mode === "120000") {
      errors.push(`plugin/${relPath}: symlinks are not allowed`);
      continue;
    }
    if (mode === "100755") {
      errors.push(`plugin/${relPath}: executable git mode 100755 is disallowed inside plugin/`);
      continue;
    }
    if (/(^|\/)scripts(\/|$)/.test(relPath)) {
      errors.push(`plugin/${relPath}: scripts directory is not allowed inside plugin/`);
      continue;
    }

    const absPath = join(pluginDir, ...relPath.split("/"));
    if (!existsSync(absPath)) {
      errors.push(`plugin/${relPath}: git-tracked file is missing from working tree`);
      continue;
    }
    const lst = lstatSync(absPath);
    if (lst.isSymbolicLink()) {
      errors.push(`plugin/${relPath}: symlinks are not allowed`);
      continue;
    }
    if (!lst.isFile()) {
      errors.push(`plugin/${relPath}: unsupported filesystem entry`);
      continue;
    }
    files.push({ absPath, relPath, stat: lst });
  }

  if (files.length === 0 && errors.length === 0) {
    errors.push("No git-tracked files found under plugin/");
  }

  files.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return { files, errors };
}

export function createDeterministicZip(entries) {
  // Fixed DOS timestamp: 1980-01-01 00:00:00 UTC for reproducible builds.
  const DOS_TIME = 0x0000;
  const DOS_DATE = 0x0021;
  const UTF8_FLAG = 0x0800;

  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of sorted) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const uncompressed = entry.data;
    const deflated = deflateRawSync(uncompressed, { level: 9 });
    const useDeflate = deflated.length < uncompressed.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? deflated : uncompressed;
    const checksum = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(UTF8_FLAG, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(DOS_TIME, 10);
    localHeader.writeUInt16LE(DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localParts.push(localHeader, nameBytes, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory file header signature
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // Version made by: Unix, 2.0
    centralHeader.writeUInt16LE(20, 6); // Version needed
    centralHeader.writeUInt16LE(UTF8_FLAG, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(DOS_TIME, 12);
    centralHeader.writeUInt16LE(DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra length
    centralHeader.writeUInt16LE(0, 32); // Comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal file attributes
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // External attributes (-rw-r--r--)
    centralHeader.writeUInt32LE(offset, 42); // Relative offset of local header

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4); // Number of this disk
  eocd.writeUInt16LE(0, 6); // Disk where central directory starts
  eocd.writeUInt16LE(sorted.length, 8);
  eocd.writeUInt16LE(sorted.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // Comment length

  return Buffer.concat([...localParts, centralDir, eocd]);
}

export function readZipEntries(zipBuffer) {
  const errors = [];
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length < 22) {
    return { ok: false, entries: [], errors: ["ZIP archive is too small or invalid"] };
  }

  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  for (let pos = zipBuffer.length - 22; pos >= minOffset; pos--) {
    if (zipBuffer.readUInt32LE(pos) === 0x06054b50) {
      const commentLen = zipBuffer.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === zipBuffer.length) {
        eocdOffset = pos;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    return { ok: false, entries: [], errors: ["ZIP archive is missing end-of-central-directory record"] };
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > eocdOffset) {
    return { ok: false, entries: [], errors: ["ZIP central directory extends beyond archive"] };
  }

  const entries = [];
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize) {
      errors.push(`ZIP central directory entry ${i} is truncated`);
      break;
    }
    if (zipBuffer.readUInt32LE(cursor) !== 0x02014b50) {
      errors.push(`ZIP central directory entry ${i} has invalid signature`);
      break;
    }

    const method = zipBuffer.readUInt16LE(cursor + 10);
    const expectedCrc = zipBuffer.readUInt32LE(cursor + 16);
    const compSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompSize = zipBuffer.readUInt32LE(cursor + 24);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localOffset = zipBuffer.readUInt32LE(cursor + 42);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      errors.push(`ZIP central directory entry ${i} metadata is truncated`);
      break;
    }
    const name = zipBuffer.subarray(cursor + 46, nameEnd).toString("utf8");
    cursor = nameEnd + extraLen + commentLen;

    if (localOffset + 30 > cdOffset || zipBuffer.readUInt32LE(localOffset) !== 0x04034b50) {
      errors.push(`ZIP local header for ${name} is missing or invalid`);
      continue;
    }
    const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart > cdOffset) {
      errors.push(`ZIP local header for ${name} extends beyond central directory`);
      continue;
    }
    const localName = zipBuffer
      .subarray(localOffset + 30, localOffset + 30 + localNameLen)
      .toString("utf8");
    if (localName !== name) {
      errors.push(`ZIP entry name mismatch between central directory (${name}) and local header (${localName})`);
      continue;
    }

    const dataEnd = dataStart + compSize;
    if (dataEnd > cdOffset) {
      errors.push(`ZIP entry ${name} payload is truncated`);
      continue;
    }

    const payload = zipBuffer.subarray(dataStart, dataEnd);
    let data;
    try {
      if (method === 0) {
        data = Buffer.from(payload);
      } else if (method === 8) {
        data = inflateRawSync(payload);
      } else {
        errors.push(`ZIP entry ${name} uses unsupported compression method (${method})`);
        continue;
      }
    } catch (error) {
      errors.push(
        `ZIP entry ${name} decompression failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }

    if (data.length !== uncompSize) {
      errors.push(`ZIP entry ${name} size mismatch (expected ${uncompSize}, got ${data.length})`);
      continue;
    }
    const actualCrc = crc32(data);
    if (actualCrc !== expectedCrc) {
      errors.push(`ZIP entry ${name} CRC32 mismatch`);
      continue;
    }

    entries.push({ name, data });
  }

  return { ok: errors.length === 0, entries, errors };
}

export function injectOpenAiZipMetadata(entries) {
  return entries.map((entry) => {
    if (entry.name === ".mcp.json") {
      const parsed = JSON.parse(entry.data.toString("utf8"));
      const openAiMcp = {
        ...parsed,
        mcpServers: {
          ...parsed.mcpServers,
          majir: {
            ...parsed.mcpServers.majir,
            extensions: {
              "com.openai": {
                auth: {
                  type: OPENAI_MCP_AUTH_EXTENSION.auth.type,
                  authorizationUrl: OPENAI_MCP_AUTH_EXTENSION.auth.authorizationUrl,
                  tokenUrl: OPENAI_MCP_AUTH_EXTENSION.auth.tokenUrl,
                  scopes: [...OPENAI_MCP_AUTH_EXTENSION.auth.scopes],
                  client: {
                    mode: OPENAI_MCP_AUTH_EXTENSION.auth.client.mode,
                  },
                },
              },
            },
          },
        },
      };
      return {
        name: entry.name,
        data: Buffer.from(`${JSON.stringify(openAiMcp, null, 2)}\n`, "utf8"),
      };
    }

    if (entry.name === ".claude-plugin/plugin.json") {
      const parsed = JSON.parse(entry.data.toString("utf8"));
      const openAiManifest = {
        ...parsed,
        extensions: {
          "com.openai": {
            onboardingSkill: OPENAI_ONBOARDING_SKILL_PATH,
          },
        },
      };
      return {
        name: entry.name,
        data: Buffer.from(`${JSON.stringify(openAiManifest, null, 2)}\n`, "utf8"),
      };
    }

    return entry;
  });
}

export function validateOpenAiZipEntries(entries) {
  const errors = [];
  const entryMap = new Map(entries.map((entry) => [entry.name, entry.data]));

  // Validate zipped .mcp.json OpenAI mixed-auth extension.
  const mcpBuf = entryMap.get(".mcp.json");
  if (!mcpBuf) {
    errors.push("Zipped OpenAI artifact is missing .mcp.json");
  } else {
    try {
      const mcp = JSON.parse(mcpBuf.toString("utf8"));
      const majirServer = mcp?.mcpServers?.majir;
      if (!isPlainObject(majirServer)) {
        errors.push("Zipped .mcp.json is missing mcpServers.majir object");
      } else {
        if (majirServer.type !== "http") {
          errors.push(
            `Zipped .mcp.json mcpServers.majir.type must be "http" (got ${JSON.stringify(majirServer.type)})`,
          );
        }
        if (majirServer.url !== CLAUDE_PURE_MCP_URL) {
          errors.push(
            `Zipped .mcp.json mcpServers.majir.url must be "${CLAUDE_PURE_MCP_URL}" (got ${JSON.stringify(majirServer.url)})`,
          );
        }
        const auth = majirServer.extensions?.["com.openai"]?.auth;
        if (!isPlainObject(auth)) {
          errors.push('Zipped .mcp.json is missing extensions["com.openai"].auth');
        } else {
          if (auth.type !== "mixed") {
            errors.push(
              `Zipped .mcp.json extensions["com.openai"].auth.type must be "mixed" (got ${JSON.stringify(auth.type)})`,
            );
          }
          if (
            !isValidHttpsUrl(auth.authorizationUrl) ||
            auth.authorizationUrl !== OPENAI_MCP_AUTH_EXTENSION.auth.authorizationUrl
          ) {
            errors.push(
              `Zipped .mcp.json authorizationUrl must be "${OPENAI_MCP_AUTH_EXTENSION.auth.authorizationUrl}"`,
            );
          }
          if (
            !isValidHttpsUrl(auth.tokenUrl) ||
            auth.tokenUrl !== OPENAI_MCP_AUTH_EXTENSION.auth.tokenUrl
          ) {
            errors.push(
              `Zipped .mcp.json tokenUrl must be "${OPENAI_MCP_AUTH_EXTENSION.auth.tokenUrl}"`,
            );
          }
          const expectedScopes = OPENAI_MCP_AUTH_EXTENSION.auth.scopes;
          const scopesValid =
            Array.isArray(auth.scopes) &&
            auth.scopes.length === expectedScopes.length &&
            expectedScopes.every((scope, idx) => auth.scopes[idx] === scope);
          if (!scopesValid) {
            errors.push(
              `Zipped .mcp.json scopes must match live OAuth metadata ${JSON.stringify(expectedScopes)} (got ${JSON.stringify(auth.scopes)})`,
            );
          }
          if (auth.client?.mode !== "cimd") {
            errors.push(
              `Zipped .mcp.json client.mode must be "cimd" (got ${JSON.stringify(auth.client?.mode)})`,
            );
          }
        }
      }
    } catch (error) {
      errors.push(
        `Invalid JSON in zipped .mcp.json: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // Validate zipped .claude-plugin/plugin.json OpenAI onboardingSkill extension.
  const manifestBuf = entryMap.get(".claude-plugin/plugin.json");
  if (!manifestBuf) {
    errors.push("Zipped OpenAI artifact is missing .claude-plugin/plugin.json");
  } else {
    try {
      const manifest = JSON.parse(manifestBuf.toString("utf8"));
      if (!isPlainObject(manifest)) {
        errors.push("Zipped .claude-plugin/plugin.json must be a JSON object");
      } else {
        if ("onboardingSkill" in manifest) {
          errors.push(
            'Zipped .claude-plugin/plugin.json must not include top-level "onboardingSkill" (use extensions["com.openai"].onboardingSkill)',
          );
        }
        const onboardingSkill = manifest.extensions?.["com.openai"]?.onboardingSkill;
        if (onboardingSkill !== OPENAI_ONBOARDING_SKILL_PATH) {
          errors.push(
            `Zipped .claude-plugin/plugin.json extensions["com.openai"].onboardingSkill must be "${OPENAI_ONBOARDING_SKILL_PATH}" (got ${JSON.stringify(onboardingSkill)})`,
          );
        } else {
          const targetEntryName = onboardingSkill.replace(/^\.\//, "");
          if (!entryMap.has(targetEntryName)) {
            errors.push(
              `Zipped OpenAI artifact is missing onboarding skill file ${targetEntryName}`,
            );
          }
        }
      }
    } catch (error) {
      errors.push(
        `Invalid JSON in zipped .claude-plugin/plugin.json: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return { ok: errors.length === 0, errors };
}

export function verifyAndCollectPlugin(repoRoot = REPO_ROOT, { bannedTerms } = {}) {
  const pluginDir = join(repoRoot, "plugin");
  const isGitWorktree = existsSync(join(repoRoot, ".git"));
  const errors = [];
  const checks = [];

  if (!existsSync(pluginDir)) {
    return { ok: false, version: null, errors: ["plugin/ directory does not exist"], checks };
  }

  // 1. plugin/.claude-plugin/plugin.json (must stay Claude-pure in Git)
  const manifestPath = join(pluginDir, ".claude-plugin", "plugin.json");
  let manifest = null;
  if (!existsSync(manifestPath)) {
    errors.push("Missing plugin/.claude-plugin/plugin.json");
  } else {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (!isPlainObject(parsed)) {
        errors.push("plugin/.claude-plugin/plugin.json must be a JSON object");
      } else {
        manifest = parsed;
      }
    } catch (error) {
      errors.push(
        `Invalid JSON in plugin/.claude-plugin/plugin.json: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const version = typeof manifest?.version === "string" ? manifest.version.trim() : "";
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    errors.push(
      `plugin/.claude-plugin/plugin.json has invalid semver version (${version || "missing"})`,
    );
  }
  if (manifest && manifest.icon !== "./.claude-plugin/icon.png") {
    errors.push(
      `plugin/.claude-plugin/plugin.json icon must be "./.claude-plugin/icon.png" (got ${JSON.stringify(manifest.icon)})`,
    );
  }
  if (manifest && "onboardingSkill" in manifest) {
    errors.push(
      'plugin/.claude-plugin/plugin.json must not include top-level "onboardingSkill" in Git (OpenAI extensions["com.openai"].onboardingSkill is injected only into the built ZIP)',
    );
  }
  if (manifest && "extensions" in manifest) {
    errors.push(
      'plugin/.claude-plugin/plugin.json must not include "extensions" in Git (keep Git Claude-pure; OpenAI metadata is injected only into the built ZIP)',
    );
  }
  if (manifest && "auth" in manifest) {
    errors.push('plugin/.claude-plugin/plugin.json must not include "auth" in Git');
  }

  const onboardingRelPath = OPENAI_ONBOARDING_SKILL_PATH.replace(/^\.\//, "");
  if (!existsSync(join(pluginDir, ...onboardingRelPath.split("/")))) {
    errors.push(
      `Missing plugin/${onboardingRelPath} required for OpenAI ZIP injection`,
    );
  }

  // 2. plugin/CHANGELOG.md top heading must match plugin.json version
  const changelogPath = join(pluginDir, "CHANGELOG.md");
  let changelogVersion = null;
  if (!existsSync(changelogPath)) {
    errors.push("Missing plugin/CHANGELOG.md");
  } else {
    const lines = readFileSync(changelogPath, "utf8").split(/\r?\n/);
    const firstH2 = lines.find((line) => /^##(?:\s|$)/.test(line.trimStart()))?.trim() ?? "";
    const match = firstH2.match(
      /^##\s+\[?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\]?(?:\s|$)/,
    );
    changelogVersion = match ? match[1] : null;
    if (!changelogVersion || changelogVersion !== version) {
      errors.push(
        `plugin/.claude-plugin/plugin.json version (${version || "missing"}) does not match first plugin/CHANGELOG.md heading (${firstH2 || "none"})`,
      );
    } else {
      checks.push(`version_sync: ${version} matches plugin/CHANGELOG.md`);
    }
  }

  // Optional: keep Codex marketplace manifest version aligned when present.
  const marketplacePath = join(repoRoot, ".agents", "plugins", "marketplace.json");
  if (existsSync(marketplacePath) && version) {
    try {
      const mp = JSON.parse(readFileSync(marketplacePath, "utf8"));
      const entry = Array.isArray(mp?.plugins)
        ? mp.plugins.find((p) => p?.name === "majir")
        : null;
      if (entry && entry.version !== version) {
        errors.push(
          `.agents/plugins/marketplace.json majir version (${entry.version}) does not match plugin.json (${version})`,
        );
      } else if (entry) {
        checks.push(`marketplace_sync: .agents/plugins/marketplace.json matches ${version}`);
      }
    } catch (error) {
      errors.push(
        `Invalid JSON in .agents/plugins/marketplace.json: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // 3. Strict Claude-pure MCP endpoint verification on Git's plugin/.mcp.json
  const mcpPath = join(pluginDir, ".mcp.json");
  if (!existsSync(mcpPath)) {
    errors.push("Missing plugin/.mcp.json");
  } else {
    try {
      const mcp = JSON.parse(readFileSync(mcpPath, "utf8"));
      let mcpValid = true;
      if (!isPlainObject(mcp)) {
        errors.push("plugin/.mcp.json must be a JSON object");
        mcpValid = false;
      } else {
        if ("extensions" in mcp) {
          errors.push(
            'plugin/.mcp.json must not include "extensions" in Git (keep Git Claude-pure; OpenAI metadata is injected only into the built ZIP)',
          );
          mcpValid = false;
        }
        const extraTopKeys = Object.keys(mcp).filter(
          (key) => key !== "mcpServers" && key !== "extensions",
        );
        if (extraTopKeys.length > 0) {
          errors.push(
            `plugin/.mcp.json must contain only "mcpServers" in Git (unexpected keys: ${extraTopKeys.join(", ")})`,
          );
          mcpValid = false;
        }
        if (!isPlainObject(mcp.mcpServers)) {
          errors.push("plugin/.mcp.json must contain an mcpServers object");
          mcpValid = false;
        } else {
          const extraServers = Object.keys(mcp.mcpServers).filter((key) => key !== "majir");
          if (extraServers.length > 0) {
            errors.push(
              `plugin/.mcp.json mcpServers must contain only "majir" in Git (unexpected servers: ${extraServers.join(", ")})`,
            );
            mcpValid = false;
          }
          const majirServer = mcp.mcpServers.majir;
          if (!isPlainObject(majirServer)) {
            errors.push("plugin/.mcp.json must contain mcpServers.majir object");
            mcpValid = false;
          } else {
            if ("extensions" in majirServer) {
              errors.push(
                'plugin/.mcp.json mcpServers.majir must not include "extensions" in Git (keep Git Claude-pure; OpenAI auth metadata is injected only into the built ZIP)',
              );
              mcpValid = false;
            }
            const extraServerKeys = Object.keys(majirServer).filter(
              (key) => key !== "type" && key !== "url" && key !== "extensions",
            );
            if (extraServerKeys.length > 0) {
              errors.push(
                `plugin/.mcp.json mcpServers.majir must contain only "type" and "url" in Git (unexpected keys: ${extraServerKeys.join(", ")})`,
              );
              mcpValid = false;
            }
            if (majirServer.type !== "http") {
              errors.push(
                `plugin/.mcp.json mcpServers.majir.type must be "http" (got ${JSON.stringify(majirServer.type)})`,
              );
              mcpValid = false;
            }
            if (majirServer.url !== CLAUDE_PURE_MCP_URL) {
              errors.push(
                `plugin/.mcp.json mcpServers.majir.url must be "${CLAUDE_PURE_MCP_URL}" (got ${JSON.stringify(majirServer.url)})`,
              );
              mcpValid = false;
            }
          }
        }
      }
      if (mcpValid) {
        checks.push(`mcp_claude_pure: type=http url=${CLAUDE_PURE_MCP_URL} (no extensions in Git)`);
      }
    } catch (error) {
      errors.push(
        `Invalid JSON in plugin/.mcp.json: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // 4. Icon verification (512x512 RGBA colorType 6, transparent top-left corner)
  const iconPath = join(pluginDir, ".claude-plugin", "icon.png");
  let iconMeta = null;
  if (!existsSync(iconPath)) {
    errors.push("Missing plugin/.claude-plugin/icon.png");
  } else {
    const iconCheck = verifyPngIcon(readFileSync(iconPath));
    iconMeta = iconCheck.metadata;
    if (!iconCheck.ok) {
      errors.push(...iconCheck.errors);
    } else {
      checks.push(
        `icon_png: ${iconMeta.width}x${iconMeta.height} RGBA colorType=${iconMeta.colorType} topLeftAlpha=${iconMeta.topLeftRgba[3]}`,
      );
    }
  }

  // 5. Hygiene, mandatory Claude directory prose compliance, and optional env-var banned-term scan
  const extraBanned = Array.isArray(bannedTerms) ? bannedTerms : parseBannedTermsEnv();
  const { files: collected, errors: collectErrors } = isGitWorktree
    ? collectGitTrackedPluginFiles(repoRoot, pluginDir)
    : walkPluginFiles(pluginDir);
  errors.push(...collectErrors);

  const rawEntries = [];
  let markdownFilesChecked = 0;
  for (const item of collected) {
    const baseName = posix.basename(item.relPath);
    const ext = extname(item.relPath).toLowerCase();

    if (ext === ".svg") {
      errors.push(`plugin/${item.relPath}: .svg files are disallowed inside plugin/`);
      continue;
    }
    if (!ALLOWED_PLUGIN_EXACT.has(baseName) && !ALLOWED_PLUGIN_EXTS.has(ext)) {
      errors.push(
        `plugin/${item.relPath}: disallowed file type (${ext || "no extension"}) inside plugin/`,
      );
      continue;
    }
    if ((item.stat.mode & 0o111) !== 0) {
      errors.push(`plugin/${item.relPath}: executable file mode is disallowed inside plugin/`);
      continue;
    }

    const buf = readFileSync(item.absPath);
    if (buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21) {
      errors.push(`plugin/${item.relPath}: shebang header (#!) is disallowed inside plugin/`);
      continue;
    }

    if (ALLOWED_PLUGIN_EXACT.has(baseName) || TEXT_EXTS.has(ext)) {
      const text = buf.toString("utf8");
      let fileFailed = false;
      const scan = scanTextForDisallowedTerms(text, extraBanned);
      if (scan.matched) {
        errors.push(`plugin/${item.relPath}: contains ${scan.reason}`);
        fileFailed = true;
      }
      if (ext === ".md") {
        markdownFilesChecked += 1;
        const proseScan = scanMarkdownForClaudeCompliance(text);
        if (!proseScan.ok) {
          for (const violation of proseScan.violations) {
            errors.push(
              `plugin/${item.relPath}: Claude directory prose compliance violation (${violation.description}: ${JSON.stringify(violation.sample)})`,
            );
          }
          fileFailed = true;
        }
      }
      if (item.relPath === "README.md" || item.relPath.startsWith("skills/")) {
        const retiredHits = RETIRED_REFERENCES.filter((term) => text.includes(term));
        if (retiredHits.length > 0) {
          errors.push(
            `plugin/${item.relPath}: contains retired references (${retiredHits.join(", ")})`,
          );
          fileFailed = true;
        }
      }
      if (fileFailed) {
        continue;
      }
    }

    rawEntries.push({ name: item.relPath, data: buf });
  }
  if (errors.length === 0) {
    const sourceLabel = isGitWorktree ? "git-tracked files" : "fixture files";
    checks.push(
      `plugin_hygiene: ${rawEntries.length} ${sourceLabel}, zero .svg/scripts/shebangs/banned terms`,
    );
    checks.push(
      `claude_prose_compliance: ${markdownFilesChecked} plugin markdown files passed mandatory directory prose rules`,
    );
  }

  // 6. Ensure dist/ stays ignored by .gitignore
  const gitignorePath = join(repoRoot, ".gitignore");
  if (!existsSync(gitignorePath)) {
    errors.push("Missing .gitignore (dist/ must be ignored)");
  } else {
    const gitignoreLines = readFileSync(gitignorePath, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim());
    if (!gitignoreLines.includes("dist/") && !gitignoreLines.includes("/dist/")) {
      errors.push(".gitignore must include dist/ so binary ZIP archives are never committed");
    } else {
      checks.push("gitignore_dist: dist/ is ignored");
    }
  }

  // Confirm git ignores the output path when inside a git worktree.
  if (version && isGitWorktree) {
    try {
      execFileSync("git", ["check-ignore", "-q", `dist/majir-plugin-v${version}.zip`], {
        cwd: repoRoot,
        stdio: "ignore",
      });
    } catch {
      errors.push(`git check-ignore failed for dist/majir-plugin-v${version}.zip`);
    }
  }

  // 7. Inject OpenAI extensions["com.openai"] metadata ONLY into the in-memory ZIP entries.
  let zipEntries = rawEntries;
  if (errors.length === 0) {
    try {
      zipEntries = injectOpenAiZipMetadata(rawEntries);
      const openAiCheck = validateOpenAiZipEntries(zipEntries);
      if (!openAiCheck.ok) {
        errors.push(...openAiCheck.errors);
      } else {
        checks.push(
          'openai_zip_manifest: injected extensions["com.openai"] (mixed/cimd auth scopes=["mcp:tools"] + onboardingSkill="./skills/get-started/SKILL.md") into ZIP only',
        );
      }
    } catch (error) {
      errors.push(
        `Failed to inject OpenAI ZIP metadata: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    version: version || null,
    checks,
    errors,
    entries: zipEntries,
    icon: iconMeta,
  };
}

export function buildPortalZip({ repoRoot = REPO_ROOT, checkOnly = false, bannedTerms } = {}) {
  const result = verifyAndCollectPlugin(repoRoot, { bannedTerms });
  if (!result.ok) {
    return {
      ok: false,
      version: result.version ?? null,
      checkOnly,
      checks: result.checks,
      errors: result.errors,
    };
  }

  const zipFileName = `majir-plugin-v${result.version}.zip`;
  const distDir = join(repoRoot, "dist");
  const zipPath = join(distDir, zipFileName);
  const zipRelPath = posix.join("dist", zipFileName);
  const zipBuffer = createDeterministicZip(result.entries);

  // Round-trip verify the generated ZIP bytes and its injected OpenAI manifests.
  const unpacked = readZipEntries(zipBuffer);
  if (!unpacked.ok) {
    return {
      ok: false,
      version: result.version ?? null,
      checkOnly,
      checks: result.checks,
      errors: unpacked.errors,
    };
  }
  const zippedValidation = validateOpenAiZipEntries(unpacked.entries);
  if (!zippedValidation.ok) {
    return {
      ok: false,
      version: result.version ?? null,
      checkOnly,
      checks: result.checks,
      errors: zippedValidation.errors,
    };
  }

  const sha256 = sha256Hex(zipBuffer);

  if (!checkOnly) {
    mkdirSync(distDir, { recursive: true });
    writeFileSync(zipPath, zipBuffer);
  }

  return {
    ok: true,
    version: result.version,
    checkOnly,
    outputPath: zipRelPath,
    bytes: zipBuffer.length,
    sha256,
    checks: result.checks,
    files: result.entries.map((entry) => ({ path: entry.name, bytes: entry.data.length })),
  };
}

const isDirectRun =
  typeof process.argv[1] === "string" && resolve(process.argv[1]) === __filename;

if (isDirectRun) {
  const checkOnly =
    process.argv.includes("--check-only") || process.argv.includes("--dry-run");
  const wantJson = process.argv.includes("--json");
  const out = buildPortalZip({ checkOnly });

  if (!out.ok) {
    if (wantJson) {
      const safeFailure = {
        ok: false,
        version: out.version ?? null,
        checkOnly: Boolean(out.checkOnly),
        checks: out.checks ?? [],
        errors: out.errors ?? [],
      };
      console.error(JSON.stringify(safeFailure, null, 2));
    } else {
      console.error("Plugin portal ZIP build failed:");
      for (const err of out.errors) {
        console.error(`  - ${err}`);
      }
    }
    process.exit(1);
  }

  if (wantJson) {
    console.log(JSON.stringify(out, null, 2));
  } else {
    console.log(
      out.checkOnly
        ? `Plugin verification passed for v${out.version} (check-only mode).`
        : `Built ${out.outputPath} (v${out.version})`,
    );
    for (const check of out.checks) {
      console.log(`  [PASS] ${check}`);
    }
    console.log(`Files (${out.files.length}):`);
    for (const file of out.files) {
      console.log(`  ${String(file.bytes).padStart(7, " ")}  ${file.path}`);
    }
    console.log(`ZIP size: ${out.bytes} bytes`);
    console.log(`SHA-256:  ${out.sha256}`);
  }
}
