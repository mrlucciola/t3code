// Keeps the fork stack on the trunk tip, with the generated tail last.
// Usage: node fork/tools/sync.mjs [--dry-run] [--head <ref>] [--regen-tail]
// The core (`rebuild`) writes git objects only; `main` alone moves refs and runs the checks.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { REPO, git, loadPolicy, mergeBase, resolve, stack, trunkRef } from "./lib.mjs";
import { regenFromRef } from "./regen.mjs";

const SKILL = "fork/skills/fork-sync/SKILL.md";
// `git fetch trunk` moves this ref, not the trunk ref. The operator picks the target, so sync only warns.
export const TRUNK_UPSTREAM = "refs/remotes/trunk/main";
const TAIL_SUBJECT = (policy) =>
  `fork(${policy.generated.feature}): regenerate package.json for bun`;
// The tail is generated, so who runs sync must not change it: range-diff then pairs it as `=`,
// and one parent and tree give one SHA on every machine.
const TAIL_ID = {
  GIT_AUTHOR_NAME: "fork-sync",
  GIT_AUTHOR_EMAIL: "fork-sync@invalid",
  GIT_AUTHOR_DATE: "1700000000 +0000",
  GIT_COMMITTER_NAME: "fork-sync",
  GIT_COMMITTER_EMAIL: "fork-sync@invalid",
  GIT_COMMITTER_DATE: "1700000000 +0000",
};

const isTail = (c, policy) => c.class === "fork" && c.feature === policy.generated.feature;

function commitMeta(sha) {
  const raw = git(["cat-file", "commit", sha], { raw: true });
  const cut = raw.indexOf("\n\n");
  const header = raw.slice(0, cut);
  const author = /^author (.*) <(.*)> (\d+ [+-]\d{4})$/m.exec(header);
  return {
    tree: /^tree (\S+)$/m.exec(header)[1],
    message: raw.slice(cut + 2),
    env: { GIT_AUTHOR_NAME: author[1], GIT_AUTHOR_EMAIL: author[2], GIT_AUTHOR_DATE: author[3] },
  };
}

function commitTree(tree, parent, meta) {
  return git(["commit-tree", tree, "-p", parent], { input: meta.message, env: meta.env });
}

// Replays commits onto `onto`, oldest first. A commit whose parent is unchanged is kept as it is,
// so a second run returns the same SHAs. A conflicted replay continues on the tree with markers.
export function replay(commits, onto) {
  let cur = onto;
  const results = [];
  for (const c of commits) {
    if (c.parents.length !== 1) throw new Error(`law 6 merge: ${c.sha.slice(0, 10)} ${c.subject}`);
    if (cur === c.parents[0]) {
      results.push({ c, sha: c.sha, conflicts: [] });
      cur = c.sha;
      continue;
    }
    const r = NodeChildProcess.spawnSync(
      "git",
      [
        "-C",
        REPO,
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--merge-base",
        c.parents[0],
        cur,
        c.sha,
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    if (r.status !== 0 && r.status !== 1)
      throw new Error(`merge-tree ${c.sha}: ${r.stderr.trim()}`);
    const lines = r.stdout.split("\n");
    // With --name-only, the conflicted paths follow the tree line, up to the first blank line.
    const end = lines.indexOf("", 1);
    const conflicts = r.status === 1 ? lines.slice(1, end === -1 ? undefined : end) : [];
    cur = commitTree(lines[0], cur, commitMeta(c.sha));
    results.push({ c, sha: cur, conflicts });
  }
  return { tip: cur, results };
}

// `top`'s tree with `package.json` from regen. Returns `oldTail` itself when it already has this
// parent and tree, so a rerun keeps the same SHA.
export function buildTail(top, { oldTail = null, policy = loadPolicy() } = {}) {
  const entries = git(["ls-tree", "-z", top], { raw: true }).split("\0").filter(Boolean);
  const pkgBlob = git(["hash-object", "-w", "--stdin"], { input: regenFromRef(top).text });
  const kept = entries.filter((e) => e.slice(e.indexOf("\t") + 1) !== "package.json");
  const added = `100644 blob ${pkgBlob}\tpackage.json`;
  const tree = git(["mktree", "-z"], { input: [...kept, added].join("\0") + "\0" });
  if (oldTail && git(["rev-parse", `${oldTail}^`]) === top && commitMeta(oldTail).tree === tree)
    return oldTail;
  return git(["commit-tree", tree, "-p", top], {
    input: `${TAIL_SUBJECT(policy)}\n`,
    env: TAIL_ID,
  });
}

// Pure core: head SHA in, new head SHA out. `onto` null replays on the stack's own base (--regen-tail).
export function rebuild(head, { onto = null, forecastOnly = false, policy = loadPolicy() } = {}) {
  const trunk = resolve(trunkRef(policy));
  const base = mergeBase(head, trunk);
  const commits = stack(base, head, policy);
  const tails = commits.filter((c) => isTail(c, policy));
  const rest = commits.filter((c) => !isTail(c, policy));
  const target = onto ?? base;
  const { tip, results } = replay(rest, target);
  const conflicts = results.filter((r) => r.conflicts.length);
  const out = { trunk, base, head, commits, tails, results, conflicts, sha: null };
  if (forecastOnly || conflicts.length) return out;
  out.sha = buildTail(tip, { oldTail: tails.at(-1)?.sha ?? null, policy });
  return out;
}

// Current = one tail, last, changing exactly `package.json` to fresh regen output.
export function tailIsCurrent(commits, policy = loadPolicy()) {
  const last = commits.at(-1);
  if (!last || !isTail(last, policy) || commits.filter((c) => isTail(c, policy)).length !== 1)
    return false;
  const touched = git(["diff-tree", "-r", "--no-commit-id", "--name-only", last.sha]);
  if (touched !== "package.json") return false;
  return (
    regenFromRef(`${last.sha}^`).text === git(["show", `${last.sha}:package.json`], { raw: true })
  );
}

// Moves the checked-out branch from `from` to `to`. Skip-worktree paths stay unwritten, because a
// sparse or sandboxed work tree cannot hold them; `reset --keep` would try to write them.
function moveBranch(from, to) {
  const list = (args) => git(args, { raw: true }).split("\0").filter(Boolean);
  const changed = list(["diff-tree", "-r", "-z", "--no-renames", "--name-only", from, to]);
  const skipAll = new Set(
    list(["ls-files", "-v", "-z"])
      .filter((l) => l.startsWith("S "))
      .map((l) => l.slice(2)),
  );
  const skipped = changed.filter((p) => skipAll.has(p));
  const inFrom = new Set(list(["ls-tree", "-r", "-z", "--name-only", from]));
  const staged = new Set(list(["diff", "--cached", "--name-only", "-z", from]));
  // A work-tree file whose bytes already equal the blob in `to` (a regenerated file) is not local work:
  // the blob holds those bytes, so reset the file to `from` and let the move write it back.
  // A staged change in the path is local work that only the index holds, so keep it.
  for (const p of changed) {
    const file = NodePath.join(REPO, p);
    if (!NodeFS.existsSync(file) || staged.has(p)) continue;
    const want = git(["rev-parse", `${to}:${p}`], { allowFail: true });
    if (!want || want !== git(["hash-object", "--", file])) continue;
    if (inFrom.has(p)) git(["checkout", from, "--", p]);
    else NodeFS.rmSync(file);
  }
  // Refuse when a rewritten path holds local work. `reset --keep` alone overwrites an untracked
  // file in a sparse checkout (git 2.49), so check before either move.
  const live = changed.filter((p) => !skipAll.has(p));
  const dirty = new Set([...list(["diff", "--name-only", "-z", from]), ...staged]);
  const blocked = live.filter(
    (p) => dirty.has(p) || (!inFrom.has(p) && NodeFS.existsSync(NodePath.join(REPO, p))),
  );
  if (blocked.length)
    throw new Error(`local changes in paths the sync rewrites: ${blocked.slice(0, 5).join(" ")}`);
  if (skipped.length === 0) {
    git(["reset", "--keep", to]);
    return "reset --keep";
  }
  git(["read-tree", "-m", from, to]);
  const inIndex = new Set(list(["ls-files", "-z"]));
  const reskip = skipped.filter((p) => inIndex.has(p));
  if (reskip.length)
    git(["update-index", "--skip-worktree", "-z", "--stdin"], { input: reskip.join("\0") + "\0" });
  const present = live.filter((p) => inIndex.has(p));
  for (const p of live) if (!inIndex.has(p)) NodeFS.rmSync(NodePath.join(REPO, p), { force: true });
  if (present.length)
    git(["checkout-index", "-f", "-z", "--stdin"], { input: present.join("\0") + "\0" });
  git(["reset", "--soft", to]);
  return `read-tree (${skipped.length} skip-worktree paths left unwritten)`;
}

function runTool(script, args) {
  return NodeChildProcess.spawnSync(process.execPath, [NodePath.join(REPO, script), ...args], {
    cwd: REPO,
    stdio: "inherit",
  }).status;
}

export function rangeDiffSummary(oldRange, newRange) {
  const out = git(["range-diff", "--no-color", oldRange, newRange], { allowFail: true });
  if (out === null) return null;
  const counts = { "=": 0, "!": 0, "<": 0, ">": 0 };
  for (const line of out.split("\n")) {
    const m = /^\s*(?:\d+|-):\s+\S+\s+([=!<>])\s/.exec(line);
    if (m) counts[m[1]]++;
  }
  return counts;
}

function parseArgs(argv) {
  const opts = { dryRun: false, head: "HEAD", regenTail: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--regen-tail") opts.regenTail = true;
    else if (a === "--head" && argv[i + 1]) opts.head = argv[++i];
    else return null;
  }
  return opts;
}

function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    console.error("usage: sync.mjs [--dry-run] [--head <ref>] [--regen-tail]");
    return 2;
  }
  const policy = loadPolicy();
  const trunk = resolve(trunkRef(policy));
  const failed = [];
  const verify = (newHead, oldBase, oldHead, rangeDiff) => {
    const check = runTool("fork/tools/check.mjs", ["--range", `${trunk}..${newHead}`]);
    console.log(`sync: check exit ${check}`);
    if (check !== 0) failed.push("check");
    const prove = runTool("fork/tools/prove.mjs", []);
    console.log(`sync: prove exit ${prove}`);
    if (prove !== 0) failed.push("prove");
    if (!rangeDiff) return;
    const rd = rangeDiffSummary(`${oldBase}..${oldHead}`, `${trunk}..${newHead}`);
    if (rd === null) failed.push("range-diff");
    console.log(
      rd
        ? `sync: range-diff =${rd["="]} !${rd["!"]} <${rd["<"]} >${rd[">"]}`
        : "sync: range-diff failed",
    );
  };
  const done = () => {
    console.log(failed.length ? `sync: FAIL ${failed.join(", ")}` : "sync: ok");
    return failed.length ? 1 : 0;
  };

  const head = resolve(opts.head);
  const isHEAD = head === resolve("HEAD");
  const date = new Date().toISOString().slice(0, 10);
  const backup = (sha, what) => {
    const existing = git(["tag", "--points-at", sha, "-l", "fork-backup/*"]);
    if (existing) return console.log(`sync: backup exists ${existing.split("\n")[0]}`);
    const tag = `fork-backup/${date}-${sha.slice(0, 10)}`;
    git(["tag", tag, sha]);
    console.log(`sync: backup ${tag} (${what})`);
  };
  // A force push of the new head replaces the pushed head, so the pushed head needs a tag too.
  const branch = git(["rev-parse", "--symbolic-full-name", opts.head], { allowFail: true });
  const pushedRef = branch?.startsWith("refs/heads/") ? `origin/${branch.slice(11)}` : null;
  const pushed =
    pushedRef &&
    git(["rev-parse", "-q", "--verify", `refs/remotes/${pushedRef}^{commit}`], { allowFail: true });
  const keepPushed = (newHead) => {
    if (
      pushed &&
      git(["merge-base", "--is-ancestor", pushed, newHead], { allowFail: true }) === null
    )
      backup(pushed, pushedRef);
  };
  const base = mergeBase(head, trunk);
  const commits = stack(base, head, policy);
  const tail = commits.filter((c) => isTail(c, policy)).at(-1);
  console.log(
    `sync: read head ${head.slice(0, 10)} base ${base.slice(0, 10)} trunk ${trunk.slice(0, 10)} stack ${commits.length} tail ${tail ? tail.sha.slice(0, 10) : "none"}`,
  );
  const lag = git(["rev-list", "--count", `${trunk}..${TRUNK_UPSTREAM}`], { allowFail: true });
  if (lag && lag !== "0")
    console.log(
      `sync: warning: ${trunkRef(policy)} lacks ${lag} commits of ${TRUNK_UPSTREAM}; to sync onto them, run \`git update-ref ${trunkRef(policy)} <target>\` first`,
    );

  if (!opts.regenTail && base === trunk && tailIsCurrent(commits, policy)) {
    console.log("sync: up to date");
    if (opts.dryRun) return 0;
    keepPushed(head);
    verify(head, base, head, true);
    return done();
  }

  const onto = opts.regenTail ? null : trunk;
  const plan = rebuild(head, { onto, forecastOnly: true, policy });
  const files = plan.conflicts.reduce((n, r) => n + r.conflicts.length, 0);
  console.log(
    `sync: forecast ${plan.results.length} commits onto ${(onto ?? base).slice(0, 10)}, ${files} conflicted files in ${plan.conflicts.length} commits`,
  );
  for (const r of plan.conflicts)
    console.log(`  conflict ${r.c.sha.slice(0, 10)} ${r.c.subject}: ${r.conflicts.join(" ")}`);
  if (plan.conflicts.length) {
    if (!opts.dryRun) console.log(`sync: stopped, nothing changed; resolve with ${SKILL}`);
    return 2;
  }
  if (opts.dryRun) return 0;

  const result = rebuild(head, { onto, policy });
  if (result.sha === head) {
    console.log("sync: rebuild: no change");
    keepPushed(head);
    verify(head, base, head, true);
    return done();
  }
  backup(head, "head");
  keepPushed(result.sha);
  console.log(
    `sync: rebuild ${result.sha.slice(0, 10)} (${result.results.length} replayed, tail last)`,
  );
  if (isHEAD)
    console.log(
      `sync: move ${head.slice(0, 10)} -> ${result.sha.slice(0, 10)} via ${moveBranch(head, result.sha)}`,
    );
  else console.log(`sync: move skipped: --head ${opts.head} is not HEAD; new head ${result.sha}`);
  verify(result.sha, base, head, true);
  return done();
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    console.error(`sync: ${e.message}`);
    process.exitCode = 1;
  }
}
