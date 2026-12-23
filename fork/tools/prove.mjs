// Law 10: prove the fork stays wire- and data-compatible with trunk (laws 4, 5).
// Usage: node fork/tools/prove.mjs [--trunk <sha>] [--quick] [--db <file>] [--keybindings <file>]
// Extracts trunk sources at <sha> into .tmp/fork-prove/<sha>/, links the work tree's installed
// third-party modules beside them, then runs the prove-*.mjs steps.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { REPO, resolve, trunkRef } from "./lib.mjs";

const PATHS = [
  "pnpm-workspace.yaml",
  "packages/contracts",
  "packages/shared",
  "apps/server/package.json",
  "apps/server/src",
];
// The sandbox denies writes of key, cert and credential files; no prove step imports them.
const EXCLUDE = [
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*credentials*.json",
  "*service-account*.json",
  ".env",
  ".netrc",
  "*.tfstate",
];
// Earlier sources win when two install the same name; server deps first, the root install last.
const DEP_SOURCES = ["apps/server", "packages/shared", "packages/contracts", "."];
const MARKER = ".prove-complete";

function parseArgs(argv) {
  const out = { trunk: null, quick: false, db: null, keybindings: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--quick") out.quick = true;
    else if (a === "--trunk") out.trunk = argv[++i];
    else if (a === "--db") out.db = argv[++i];
    else if (a === "--keybindings") out.keybindings = argv[++i];
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

function linkThirdParty(dir) {
  const nm = NodePath.join(dir, "node_modules");
  const forbidden = [NodePath.join(REPO, "packages") + "/", NodePath.join(REPO, "apps") + "/"];
  NodeFS.mkdirSync(NodePath.join(nm, "@t3tools"), { recursive: true });
  // Relative, because `dir` is renamed after linking.
  for (const pkg of ["contracts", "shared"])
    NodeFS.symlinkSync(
      NodePath.join("..", "..", "packages", pkg),
      NodePath.join(nm, "@t3tools", pkg),
    );
  let linked = 0;
  for (const src of DEP_SOURCES) {
    const base = NodePath.join(REPO, src, "node_modules");
    if (!NodeFS.existsSync(base)) continue;
    for (const name of NodeFS.readdirSync(base)) {
      if (name.startsWith(".") || name === "@t3tools") continue;
      const entries = name.startsWith("@")
        ? NodeFS.readdirSync(NodePath.join(base, name)).map((s) => `${name}/${s}`)
        : [name];
      for (const entry of entries) {
        const dest = NodePath.join(nm, entry);
        if (NodeFS.existsSync(dest) || isLink(dest)) continue;
        let real;
        try {
          real = NodeFS.realpathSync(NodePath.join(base, entry));
        } catch {
          continue; // dangling link in the install
        }
        // A workspace link would let trunk code load the fork's own sources.
        if (forbidden.some((f) => real.startsWith(f))) continue;
        NodeFS.mkdirSync(NodePath.dirname(dest), { recursive: true });
        NodeFS.symlinkSync(real, dest);
        linked++;
      }
    }
  }
  return linked;
}

function isLink(p) {
  try {
    return NodeFS.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function ensureExtract(sha) {
  const root = NodePath.join(REPO, ".tmp", "fork-prove");
  const dir = NodePath.join(root, sha);
  // Bump `layout` when the extract or link layout changes, so an old extract is rebuilt.
  const want = JSON.stringify({ sha, paths: PATHS, layout: 2 });
  const marker = NodePath.join(dir, MARKER);
  if (NodeFS.existsSync(marker) && NodeFS.readFileSync(marker, "utf8") === want) {
    console.log(`extract reused: .tmp/fork-prove/${sha}`);
    return dir;
  }
  const tmp = `${dir}.tmp-${process.pid}`;
  NodeFS.rmSync(tmp, { recursive: true, force: true });
  NodeFS.mkdirSync(tmp, { recursive: true });
  const tar = NodeChildProcess.execFileSync(
    "git",
    ["-C", REPO, "archive", "--format=tar", sha, "--", ...PATHS],
    {
      maxBuffer: 1024 * 1024 * 1024,
    },
  );
  NodeChildProcess.execFileSync(
    "tar",
    ["-x", "-C", tmp, ...EXCLUDE.flatMap((e) => ["--exclude", e])],
    { input: tar },
  );
  const linked = linkThirdParty(tmp);
  NodeFS.writeFileSync(NodePath.join(tmp, MARKER), want);
  NodeFS.rmSync(dir, { recursive: true, force: true });
  NodeFS.renameSync(tmp, dir);
  console.log(`extract created: .tmp/fork-prove/${sha} (${linked} third-party links)`);
  return dir;
}

function run(script, args) {
  const r = NodeChildProcess.spawnSync(
    process.execPath,
    [NodePath.join(REPO, "fork/tools", script), ...args],
    { stdio: "inherit" },
  );
  return r.status === 0;
}

const opts = parseArgs(process.argv.slice(2));
const sha = resolve(opts.trunk ?? trunkRef());
console.log(`trunk ${sha}`);
const dir = ensureExtract(sha);
const failed = [];
if (!run("prove-decode.mjs", ["--trunk-dir", dir])) failed.push("decode");
// Opt-in: CI and fresh checkouts have no keybindings.json from a real server.
if (!opts.keybindings) console.log("unverified prove-keybindings: no --keybindings file");
else if (!run("prove-keybindings.mjs", ["--trunk-dir", dir, "--file", opts.keybindings]))
  failed.push("keybindings");
if (opts.quick) console.log("unverified prove-db: skipped by --quick");
else if (!run("prove-db.mjs", ["--trunk-dir", dir, ...(opts.db ? ["--db", opts.db] : [])]))
  failed.push("db");
console.log(
  failed.length === 0 ? `PASS prove: ${sha}` : `FAIL law 10 prove: ${failed.join(", ")} at ${sha}`,
);
process.exit(failed.length === 0 ? 0 : 1);
