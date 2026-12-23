// Runs sync.mjs against a throwaway clone of this repo and checks what the operator sees:
// refs, tags, the work tree and the exit status. Nothing in this repo moves.
// Usage: node fork/tools/sync-test.mjs [--tools <rev>]
// `--tools <rev>` tests `fork/tools/` as it was at <rev> (for example, to show an old bug).
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { REPO, git as repoGit, loadPolicy, mergeBase, resolve, trunkRef } from "./lib.mjs";
import { TRUNK_UPSTREAM, rebuild } from "./sync.mjs";

const SCRATCH = NodePath.join(REPO, ".tmp/fork-sync-test");
const CLONE = NodePath.join(SCRATCH, "work");
const FIXED_DATE = "1700000000 +0000";
const TODAY = new Date().toISOString().slice(0, 10);
const policy = loadPolicy();
const TAIL = `fork(${policy.generated.feature}): `;

function run(cmd, args, { cwd = CLONE, input, env, allowFail = false } = {}) {
  const r = NodeChildProcess.spawnSync(cmd, args, {
    cwd,
    input,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 256 * 1024 * 1024,
  });
  if (r.status !== 0 && !allowFail)
    throw new Error(`${cmd} ${args.join(" ")} -> ${r.status}: ${r.stderr}`);
  return r;
}
const git = (args, opts = {}) => run("git", ["-C", CLONE, ...args], opts).stdout.trimEnd();

function toolsDir() {
  const i = process.argv.indexOf("--tools");
  if (i === -1) return NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  const rev = repoGit(["rev-parse", "--verify", `${process.argv[i + 1]}^{commit}`]);
  const out = NodePath.join(SCRATCH, `tools-${rev.slice(0, 10)}`);
  NodeFS.rmSync(out, { recursive: true, force: true });
  NodeFS.mkdirSync(out, { recursive: true });
  for (const f of repoGit(["ls-tree", "--name-only", rev, "fork/tools/"]).split("\n"))
    NodeFS.writeFileSync(
      NodePath.join(out, NodePath.basename(f)),
      repoGit(["show", `${rev}:${f}`], { raw: true }),
    );
  return out;
}
const SYNC = NodePath.join(toolsDir(), "sync.mjs");

const T0 = mergeBase(resolve("HEAD"), resolve(trunkRef(policy)));
// HEAD as sync leaves it (tail last), so a fresh commit on top of the tail does not break case 1.
const H0 = rebuild(resolve("HEAD"), { onto: T0, policy }).sha;
if (!H0) throw new Error("HEAD does not replay cleanly on its own base");

// The clone shares this repo's objects. Its git dir is separate and its template is empty,
// because a sandbox can deny writes to `.git/config` and `.git/hooks`.
// The sparse checkout holds a few paths, so every other path has the skip-worktree bit.
NodeFS.rmSync(CLONE, { recursive: true, force: true });
NodeFS.rmSync(NodePath.join(SCRATCH, "work.git"), { recursive: true, force: true });
NodeFS.mkdirSync(NodePath.join(SCRATCH, "tpl"), { recursive: true });
run(
  "git",
  [
    "clone",
    "-q",
    "--shared",
    "--no-checkout",
    `--template=${NodePath.join(SCRATCH, "tpl")}`,
    `--separate-git-dir=${NodePath.join(SCRATCH, "work.git")}`,
    REPO,
    CLONE,
  ],
  { cwd: SCRATCH },
);
git(["sparse-checkout", "set", "--no-cone", "/fork/", "/*.md", "/package.json"]);
NodeFS.writeFileSync(NodePath.join(SCRATCH, "work.git/info/exclude"), ".tmp/\n");

function reset(pushed = H0) {
  git(["switch", "-q", "--discard-changes", "-C", "patch", H0]);
  git(["clean", "-fdq"]);
  setTrunk(T0);
  git(["update-ref", "-d", TRUNK_UPSTREAM]);
  git(["update-ref", "refs/remotes/origin/patch", pushed]);
  const tags = git(["tag", "-l", "fork-backup/*"]);
  if (tags) git(["tag", "-d", ...tags.split("\n")]);
}
const setTrunk = (sha) => git(["update-ref", trunkRef(policy), sha]);

// A commit on `parent` with `edits` {path: text | null}. Fixed identity and date keep the SHA stable.
function makeCommit(parent, edits, msg) {
  const env = {
    GIT_INDEX_FILE: NodePath.join(SCRATCH, "scratch.index"),
    GIT_AUTHOR_NAME: "sync-test",
    GIT_AUTHOR_EMAIL: "sync-test@invalid",
    GIT_AUTHOR_DATE: FIXED_DATE,
    GIT_COMMITTER_NAME: "sync-test",
    GIT_COMMITTER_EMAIL: "sync-test@invalid",
    GIT_COMMITTER_DATE: FIXED_DATE,
  };
  git(["read-tree", parent], { env });
  for (const [p, text] of Object.entries(edits)) {
    if (text === null) git(["update-index", "--force-remove", "--", p], { env });
    else {
      const blob = git(["hash-object", "-w", "--stdin"], { input: text });
      git(["update-index", "--add", "--cacheinfo", `100644,${blob},${p}`], { env });
    }
  }
  return git(["commit-tree", git(["write-tree"], { env }), "-p", parent, "-m", msg], { env });
}
const show = (rev, p) => git(["show", `${rev}:${p}`]) + "\n";

// Sync runs with sparse rules off, as in a normal checkout: the skip-worktree bits stay in the index.
function sync(args = [], { sparse = false, env = {} } = {}) {
  const r = run(process.execPath, [SYNC, ...args], {
    allowFail: true,
    env: {
      GIT_AUTHOR_DATE: FIXED_DATE,
      GIT_COMMITTER_DATE: FIXED_DATE,
      ...(sparse
        ? {}
        : {
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "core.sparseCheckout",
            GIT_CONFIG_VALUE_0: "false",
          }),
      ...env,
    },
  });
  return { status: r.status, out: r.stdout + r.stderr, stdout: r.stdout };
}
const snapshot = () => ({
  head: git(["rev-parse", "HEAD"]),
  branch: git(["rev-parse", "refs/heads/patch"]),
  tags: git(["for-each-ref", "--format=%(refname) %(objectname)", "refs/tags/fork-backup"]),
  status: git(["status", "--porcelain=v1", "-uall"]),
  index: git(["write-tree"]),
});
const tagLine = (sha) => `refs/tags/fork-backup/${TODAY}-${sha.slice(0, 10)} ${sha}`;
// `prove` needs the full tree and node_modules, which the sparse clone does not have.
const endOk = (r) =>
  /sync: (ok|FAIL prove)$/.test(r.stdout.trim()) && (r.status === 0 || r.status === 1);
const checkOk = () =>
  run(
    process.execPath,
    [NodePath.join(CLONE, "fork/tools/check.mjs"), "--range", `${trunkRef(policy)}..HEAD`],
    { allowFail: true },
  ).status === 0;
function stackShape() {
  const log = git(["log", "--reverse", "--format=%s", `${trunkRef(policy)}..HEAD`]).split("\n");
  return {
    n: log.length,
    tailLast: log.filter((s) => s.startsWith(TAIL)).length === 1 && log.at(-1).startsWith(TAIL),
  };
}
let failed = 0;
function scenario(name, fn) {
  let bad;
  let note = "";
  try {
    const checks = fn();
    note = checks.note ?? "";
    delete checks.note;
    bad = Object.entries(checks)
      .filter(([, v]) => !v)
      .map(([k]) => k);
  } catch (e) {
    bad = [`threw: ${e.message.split("\n")[0]}`];
  }
  if (bad.length) failed++;
  console.log(
    `${bad.length ? "FAIL" : "PASS"} ${name}${bad.length ? ` -- failed: ${bad.join(", ")}` : ""}${note ? ` -- ${note}` : ""}`,
  );
}

const README = "README.md";
const NEWFILE = "SYNC_TEST_NEW.md";
const stackPaths = new Set(git(["diff", "--name-only", T0, H0]).split("\n"));
// A trunk file outside the sparse checkout, so its index entry has the skip-worktree bit.
const SKIPPED = git(["ls-tree", "-r", "--name-only", T0, "docs/"])
  .split("\n")
  .find((p) => !stackPaths.has(p));
if ([README, SKIPPED, NEWFILE].some((p) => stackPaths.has(p)))
  throw new Error("a probe path is in the stack");
const T1 = makeCommit(
  T0,
  { [README]: show(T0, README) + "\nTrunk line 1.\n" },
  "docs: trunk advance",
);
const T1SKIP = makeCommit(
  T0,
  {
    [README]: show(T0, README) + "\nTrunk line 1.\n",
    [SKIPPED]: show(T0, SKIPPED) + "\nTrunk line 1.\n",
  },
  "docs: trunk advance with a skip-worktree path",
);
const T1NEW = makeCommit(T0, { [NEWFILE]: "trunk adds this file\n" }, "docs: trunk adds a file");
const overallDiff = git(["diff", "--binary", T0, H0]);
const stackCount = Number(git(["rev-list", "--count", `${T0}..${H0}`]));
console.log(
  `sync-test: ${NodePath.relative(REPO, SYNC)} on head ${H0.slice(0, 10)} base ${T0.slice(0, 10)}`,
);

scenario("1 up to date: nothing moves", () => {
  reset();
  const before = snapshot();
  const r = sync();
  const after = snapshot();
  return {
    "prints up to date": r.out.includes("sync: up to date"),
    "HEAD unchanged": after.head === before.head,
    "no new tag": after.tags === before.tags,
    "work tree unchanged": after.status === before.status,
    "check exit 0": r.out.includes("sync: check exit 0"),
    "ends ok": endOk(r),
  };
});

let S2 = null;
function advance(trunkSha, via) {
  reset();
  setTrunk(trunkSha);
  const r = sync();
  const after = snapshot();
  const shape = stackShape();
  const r2 = sync();
  const after2 = snapshot();
  S2 ??= after.head;
  return {
    "head moved": after.head !== H0,
    "base is the new trunk": git(["merge-base", "HEAD", trunkRef(policy)]) === trunkSha,
    "one backup tag, at the old head": after.tags === tagLine(H0),
    [`move via ${via}`]: r.out.includes(`via ${via}`),
    "same commit count, one tail, last": shape.n === stackCount && shape.tailLast,
    "same overall diff": git(["diff", "--binary", trunkSha, "HEAD"]) === overallDiff,
    "work tree clean": after.status === "",
    "check --range passes": checkOk(),
    "ends ok": endOk(r),
    "rerun is up to date and moves nothing":
      r2.out.includes("sync: up to date") &&
      after2.head === after.head &&
      after2.tags === after.tags,
  };
}
scenario("2 trunk advances (reset --keep path)", () => advance(T1, "reset --keep"));
scenario("2b trunk advances over a skip-worktree path (read-tree path)", () => ({
  ...advance(T1SKIP, "read-tree"),
  "skip-worktree bit kept": git(["ls-files", "-v", "--", SKIPPED]).startsWith("S "),
}));

scenario("3 rerun after a crash between tag and move", () => {
  reset();
  setTrunk(T1);
  git(["tag", `fork-backup/${TODAY}-${H0.slice(0, 10)}`, H0]);
  const before = snapshot();
  const r = sync();
  const after = snapshot();
  return {
    "prints backup exists": r.out.includes("sync: backup exists"),
    "no new tag": after.tags === before.tags,
    "same head as a clean run": S2 !== null && after.head === S2,
    "work tree clean": after.status === "",
    "ends ok": endOk(r),
  };
});

// Trunk edits a line that a stack commit also edits.
function conflictTrunk() {
  for (const l of git(["log", "--reverse", "--format=%H %s", `${T0}..${H0}`]).split("\n")) {
    const sha = l.slice(0, 40);
    if (l.slice(41).startsWith(TAIL)) continue;
    for (const p of git([
      "diff-tree",
      "-r",
      "--no-commit-id",
      "--diff-filter=M",
      "--name-only",
      sha,
    ])
      .split("\n")
      .filter(Boolean)) {
      if (
        run("git", ["-C", CLONE, "diff", "--quiet", T0, `${sha}^`, "--", p], { allowFail: true })
          .status !== 0
      )
        continue;
      const hunk = /^@@ -(\d+)(?:,(\d+))? /m.exec(git(["diff", "-U0", `${sha}^`, sha, "--", p]));
      if (!hunk || hunk[2] === "0") continue;
      const text = show(T0, p).split("\n");
      text[Number(hunk[1]) - 1] = "Trunk edits the same line (sync-test conflict).";
      return {
        trunk: makeCommit(
          T0,
          { [p]: text.join("\n").replace(/\n$/, "") + "\n" },
          "docs: conflicting trunk edit",
        ),
        sha,
        p,
      };
    }
  }
  throw new Error("no stack commit modifies a trunk line");
}
scenario("4 conflict: stops and changes nothing", () => {
  reset();
  const c = conflictTrunk();
  setTrunk(c.trunk);
  const before = snapshot();
  const r = sync();
  const after = snapshot();
  return {
    "exit 2": r.status === 2,
    "names the commit and file":
      r.out.includes(`conflict ${c.sha.slice(0, 10)}`) && r.out.includes(c.p),
    "prints nothing changed": r.out.includes("sync: stopped, nothing changed"),
    "HEAD and branch unchanged": after.head === before.head && after.branch === before.branch,
    "tags unchanged": after.tags === before.tags,
    "work tree and index unchanged": after.status === before.status && after.index === before.index,
  };
});

// Local work in a path that the sync rewrites must survive: sync refuses, or keeps the bytes.
const LOCAL = "local work that must survive\n";
const file = (p) => NodePath.join(CLONE, p);
const readFile = (p) => (NodeFS.existsSync(file(p)) ? NodeFS.readFileSync(file(p), "utf8") : null);
function localWork(name, trunkSha, prepare, survived, opts) {
  scenario(name, () => {
    reset();
    setTrunk(trunkSha);
    prepare();
    const r = sync([], opts);
    return {
      "local work survives": survived(),
      note: snapshot().head === H0 ? `refused, exit ${r.status}` : `moved, exit ${r.status}`,
    };
  });
}
localWork(
  "5a unstaged edit (reset --keep path)",
  T1,
  () => NodeFS.writeFileSync(file(README), LOCAL),
  () => readFile(README) === LOCAL,
);
localWork(
  "5b untracked file where trunk adds a path",
  T1NEW,
  () => NodeFS.writeFileSync(file(NEWFILE), LOCAL),
  () => readFile(NEWFILE) === LOCAL,
);
localWork(
  "5b-sparse same, sparse rules on",
  T1NEW,
  () => NodeFS.writeFileSync(file(NEWFILE), LOCAL),
  () => readFile(NEWFILE) === LOCAL,
  { sparse: true },
);
localWork(
  "5c staged edit, work tree equal to the new blob",
  T1,
  () => {
    NodeFS.writeFileSync(file(README), LOCAL);
    git(["add", "--", README]);
    NodeFS.writeFileSync(file(README), show(T1, README));
  },
  () => git(["show", `:${README}`]) + "\n" === LOCAL || readFile(README) === LOCAL,
);
localWork(
  "5d unstaged edit (read-tree path)",
  T1SKIP,
  () => NodeFS.writeFileSync(file(README), LOCAL),
  () => readFile(README) === LOCAL,
);

scenario("6 --regen-tail on an unchanged stack keeps the head", () => {
  reset();
  const before = snapshot();
  const r = sync(["--regen-tail"]);
  const after = snapshot();
  return {
    "HEAD unchanged": after.head === before.head,
    "no new tag": after.tags === before.tags,
    "ends ok": endOk(r),
  };
});

// The pushed head is a sibling of the local head (the stack was rewritten after the push).
// The force push replaces it, so it needs a backup tag even when sync moves nothing.
scenario("7 a pushed head that the push replaces gets a backup tag", () => {
  const pushed = makeCommit(`${H0}^`, { [NEWFILE]: "pushed earlier\n" }, `${TAIL}old pushed tail`);
  reset(pushed);
  const r = sync();
  const after = snapshot();
  const r2 = sync();
  const after2 = snapshot();
  return {
    "HEAD unchanged": after.head === H0,
    "one backup tag, at the pushed head": after.tags === tagLine(pushed),
    "ends ok": endOk(r),
    "rerun adds no tag": after2.tags === after.tags && after2.head === H0 && endOk(r2),
  };
});

// Two syncs by two operators: the second sees only trunk change, so range-diff shows no `!`.
scenario("8 the tail does not depend on who runs sync", () => {
  reset();
  setTrunk(T1);
  sync();
  const T2 = makeCommit(
    T1,
    { [README]: show(T1, README) + "Trunk line 2.\n" },
    "docs: trunk advance 2",
  );
  setTrunk(T2);
  const other = { GIT_AUTHOR_NAME: "Other Operator", GIT_AUTHOR_EMAIL: "other@invalid" };
  const r = sync([], {
    env: { ...other, GIT_COMMITTER_NAME: "Other Operator", GIT_COMMITTER_EMAIL: "other@invalid" },
  });
  const line =
    r.out.split("\n").find((l) => l.startsWith("sync: range-diff")) ?? "no range-diff line";
  return {
    "ends ok": endOk(r),
    "range-diff shows only =": /=\d+ !0 <0 >0$/.test(line),
    note: line,
  };
});

// `git fetch trunk` moves only the upstream ref. A trunk ref left behind it must not look up to date.
scenario("9 trunk behind its upstream: up to date warns", () => {
  reset();
  git(["update-ref", TRUNK_UPSTREAM, T1]);
  const r = sync(["--dry-run"]);
  git(["update-ref", TRUNK_UPSTREAM, T0]);
  const r2 = sync(["--dry-run"]);
  return {
    "prints up to date": r.out.includes("sync: up to date"),
    "warns trunk lacks 1 commit": r.out.includes(
      `sync: warning: ${trunkRef(policy)} lacks 1 commits of ${TRUNK_UPSTREAM}`,
    ),
    "no warning when trunk is at upstream": !r2.out.includes("sync: warning:"),
    "dry-run exit 0": r.status === 0 && r2.status === 0,
  };
});

reset();
NodeFS.rmSync(NodePath.join(SCRATCH, "scratch.index"), { force: true });
console.log(`sync-test: ${failed ? `FAIL ${failed}` : "ok"}`);
process.exitCode = failed ? 1 : 0;
