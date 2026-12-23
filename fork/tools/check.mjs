// Fork law checker. `--staged --msg <file>` runs as the commit-msg hook; `--range a..b` checks a stack.
// Rules are pure: (commit, ctx) -> [{law, check, target}]. All git and process access lives outside them.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import {
  REPO,
  git,
  loadPolicy,
  matchAny,
  mergeBase,
  parseSubject,
  resolve,
  stack,
  trunkRef,
} from "./lib.mjs";

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// Fixed identity and date, so a replay writes the same objects on every run.
const REPLAY_ENV = {
  GIT_AUTHOR_NAME: "fork-check",
  GIT_AUTHOR_EMAIL: "fork-check@invalid",
  GIT_AUTHOR_DATE: "1700000000 +0000",
  GIT_COMMITTER_NAME: "fork-check",
  GIT_COMMITTER_EMAIL: "fork-check@invalid",
  GIT_COMMITTER_DATE: "1700000000 +0000",
};

const forkLike = (c) => c.class === "fork" || c.class === "invalid";
const featureOf = (c) => (c.class === "invalid" ? "invalid" : c.feature);
const isTail = (c, policy) => c.class === "fork" && c.feature === policy.generated.feature;
const isGenerated = (path, policy) => matchAny(path, policy.generated.files);
const fail = (policy, check, target) => ({ law: policy.laws[check], check, target });

function subject(c, { policy }) {
  return c.class === "invalid" ? [fail(policy, "subject", c.subject)] : [];
}

function merge(c, { policy }) {
  return c.parentCount > 1 ? [fail(policy, "merge", c.subject)] : [];
}

function migration(c, { policy }) {
  return c.changes
    .filter((ch) => matchAny(ch.path, policy.closed.all))
    .map((ch) => fail(policy, "migration", ch.path));
}

function home(c, { policy }) {
  if (!forkLike(c)) return [];
  const feature = featureOf(c);
  const tail = isTail(c, policy);
  const allowed = (path) =>
    tail
      ? isGenerated(path, policy)
      : matchAny(path, policy.homes, { feature }) ||
        (feature === policy.toolingFeature && matchAny(path, policy.toolingHomes));
  return c.changes
    .filter((ch) => ch.status === "A" && !allowed(ch.path))
    .map((ch) => fail(policy, "home", ch.path));
}

function closed(c, { policy }) {
  if (!forkLike(c)) return [];
  const tail = isTail(c, policy);
  return c.changes
    .filter(
      (ch) => matchAny(ch.path, policy.closed.fork) && !(tail && isGenerated(ch.path, policy)),
    )
    .map((ch) => fail(policy, "closed", ch.path));
}

const quoted = (text) => [...text.matchAll(/(["'`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2]);

// Local names that `text` imports from a module whose specifier holds `mark`.
function namesImportedFrom(text, mark) {
  const names = [];
  for (const m of text.matchAll(/\bimport\s+([^;]*?)\s+from\s*(["'])([^"']*)\2/g)) {
    if (!m[3].includes(mark)) continue;
    const clause = m[1].replace(/\*\s+as\s+/g, "").replace(/\b[\w$]+\s+as\s+/g, "");
    names.push(...(clause.match(/[A-Za-z_$][\w$]*/g) ?? []).filter((n) => n !== "type"));
  }
  return names;
}

// `text` split into [outside, inside] of each bracket pair, or null if the brackets do not balance.
function split(text, open, close) {
  let depth = 0;
  const parts = ["", ""];
  for (const ch of text) {
    if (ch === close && --depth < 0) return null;
    parts[depth === 0 ? 0 : 1] += ch;
    if (ch === open) depth++;
  }
  return depth === 0 ? parts : null;
}

// True if code with its strings emptied holds an assignment (`=`, `+=`, `??=`, ...), `++` or `--`.
// Comparisons and `=>` do not count. Code inside a template `${}` is not seen.
const mutates = (code) => /=|\+\+|--/.test(code.replace(/[=!]==?|=>|(?<![<>])[<>]=/g, ""));

// One use of a fork binding: bare, called once, or one self-closing JSX element.
// Arguments and JSX attribute values must not assign or update.
function onlyUses(code, names) {
  const call = /^(?:await\s+)?([A-Za-z_$][\w$]*)(?:\.[\w$]+)*\s*(\(.*\))?$/s.exec(code);
  if (call) {
    const args = call[2] ?? "()";
    return names.includes(call[1]) && split(args, "(", ")")?.[0] === "()" && !mutates(args);
  }
  const jsx = /^<([A-Za-z_$][\w$]*)(?:\.[\w$]+)*(\s.*)?\/>$/s.exec(code);
  const attrs = jsx && split(jsx[2] ?? "", "{", "}");
  return attrs !== null && names.includes(jsx[1]) && !/[<>]/.test(attrs[0]) && !mutates(attrs[1]);
}

// A registration line holds one statement before the comment marker: one that names the
// feature's home path in a string, or one use of a binding imported from that path.
// Other code on the line, comment or not, is a trunk edit. In a script, a path-string statement
// must not assign or update, except to declare a new name. Other files use `=` for attributes.
function registers(line, { pathMark, commentMark, names, script }) {
  const cut = line.indexOf(commentMark);
  const code = cut === -1 ? line : line.slice(0, cut);
  const bare = code
    .replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')
    .trim()
    .replace(/[;,]$/, "")
    .trim();
  if (bare === "") return true;
  if (bare.includes(";")) return false;
  if (quoted(code).some((s) => s.includes(pathMark))) {
    const declared = bare.replace(/^(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*=/, "");
    return !script || !mutates(declared);
  }
  return cut !== -1 && onlyUses(bare, names);
}

function addOnly(c, { policy, baseHas, readNew }) {
  if (!forkLike(c)) return [];
  const reg = policy.registration;
  const mark = (m) => m.replaceAll("{feature}", featureOf(c));
  const pathMark = mark(reg.pathMarker);
  const commentMark = mark(reg.commentMarker);
  const tail = isTail(c, policy);
  return c.changes
    .filter(
      (ch) => ch.status !== "A" && baseHas(ch.path) && !(tail && isGenerated(ch.path, policy)),
    )
    .filter((ch) => {
      if (ch.removed > reg.maxRemovedLines || ch.added > reg.maxAddedLines) return true;
      const names = namesImportedFrom(readNew(c, ch.path) ?? "", pathMark);
      const script = /\.[cm]?[jt]sx?$/.test(ch.path);
      const ctx = { pathMark, commentMark, names, script };
      return ch.addedLines.some((line) => !registers(line, ctx));
    })
    .map((ch) => fail(policy, "addOnly", ch.path));
}

// Law 2: a feature that names another feature's home cannot be dropped without the other.
// Relative specifiers resolve against the file; tooling owns all of `fork/`, so it is exempt.
function dependsOn(c, { policy, features }) {
  if (!forkLike(c) || featureOf(c) === policy.toolingFeature) return [];
  const own = featureOf(c);
  const hits = new Set();
  for (const ch of c.changes) {
    for (const s of ch.addedLines.flatMap(quoted)) {
      const target = s.startsWith(".")
        ? NodePath.posix.join(NodePath.posix.dirname(ch.path), s)
        : s;
      const m = /(?:^|\/)fork\/([a-z0-9][a-z0-9-]*)(?:\/|$)/.exec(target);
      if (m && m[1] !== own && features.has(m[1])) hits.add(m[1]);
    }
  }
  return [...hits].map((other) => fail(policy, "removable", `${own} -> ${other}`));
}

// Staged mode skips the position check: `sync` moves the tail back to the top.
function generated(c, { policy, mode, isLast, runRegen }) {
  if (!isTail(c, policy)) {
    return c.changes
      .filter((ch) => isGenerated(ch.path, policy))
      .map((ch) => fail(policy, "generated", ch.path));
  }
  const out = c.changes
    .filter((ch) => !isGenerated(ch.path, policy))
    .map((ch) => fail(policy, "generated", ch.path));
  if (mode !== "range") return out;
  if (!isLast) out.push(fail(policy, "generated", "tail not last"));
  const code = runRegen(c.sha);
  if (code === null) out.push(fail(policy, "generated", "regen.mjs missing"));
  else if (code !== 0) out.push(fail(policy, "generated", "regen.mjs --check"));
  return out;
}

function prove(c, { policy, mode, runProve }) {
  if (mode !== "staged") return [];
  const hit = c.changes.find((ch) => matchAny(ch.path, policy.proveTriggers));
  if (!hit) return [];
  const code = runProve();
  if (code === null) return [fail(policy, "prove", "prove.mjs missing")];
  return code === 0 ? [] : [fail(policy, "prove", hit.path)];
}

export const rules = {
  subject,
  merge,
  migration,
  home,
  closed,
  addOnly,
  dependsOn,
  generated,
  prove,
};

export function checkCommit(commit, ctx) {
  return Object.values(rules).flatMap((rule) => rule(commit, ctx));
}

export function protocolRule({ policy, a, b, readFile }) {
  const { file, pattern } = policy.protocol;
  const version = (ref) => {
    const text = readFile(ref, file);
    const m = text === null ? null : new RegExp(pattern).exec(text);
    return m ? m[1] : null;
  };
  const va = version(a);
  const vb = version(b);
  if (va === null || vb === null || va !== vb) {
    return [fail(policy, "protocol", `${file} ${va ?? "missing"} -> ${vb ?? "missing"}`)];
  }
  return [];
}

// Drop each feature, replay the rest of the stack onto `a`, and report a conflict.
// Objects only: merge-tree and commit-tree write no refs.
export function removableRule({ policy, a, commits }) {
  const out = [];
  const hasMerges = commits.some((c) => c.parentCount > 1);
  const features = [...new Set(commits.filter(forkLike).map(featureOf))];
  for (const feature of features) {
    const inF = commits.map((c) => forkLike(c) && featureOf(c) === feature);
    const first = inF.indexOf(true);
    const rest = commits.slice(first).filter((_, i) => !inF[first + i]);
    if (rest.length === 0) continue;
    // Commits below the first one of the feature replay unchanged, unless merges make the order non-linear.
    let cur = hasMerges || first === 0 ? a : commits[first - 1].sha;
    const replay = hasMerges ? commits.filter((_, i) => !inF[i]) : rest;
    for (const c of replay) {
      const r = NodeChildProcess.spawnSync(
        "git",
        [
          "-C",
          REPO,
          "merge-tree",
          "--write-tree",
          "--no-messages",
          "--merge-base",
          c.parents[0] ?? EMPTY_TREE,
          cur,
          c.sha,
        ],
        { encoding: "utf8" },
      );
      if (r.status !== 0) {
        out.push({ ...fail(policy, "removable", feature), sha: c.sha });
        break;
      }
      const tree = r.stdout.split("\n")[0].trim();
      cur = git(["commit-tree", tree, "-p", cur, "-m", "fork-check replay"], { env: REPLAY_ENV });
    }
  }
  return out;
}

function unquote(s) {
  if (!s.startsWith('"')) return s;
  const bytes = [];
  const body = s.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch, "utf8"));
      continue;
    }
    const n = body[++i];
    if (/[0-7]/.test(n)) {
      bytes.push(parseInt(body.slice(i, i + 3), 8));
      i += 2;
    } else bytes.push({ a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 }[n] ?? n.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

// Added lines by path from a -U0 patch. A typechange shows as two sections with one path; both add up.
function parsePatch(patch) {
  const lines = new Map();
  let path = null;
  let inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      path = null;
      inHunk = false;
    } else if (!inHunk && line.startsWith("+++ ")) {
      const p = unquote(line.slice(4));
      path = p === "/dev/null" ? null : p.slice(2);
    } else if (line.startsWith("@@")) inHunk = true;
    else if (inHunk && path !== null && line.startsWith("+")) {
      if (!lines.has(path)) lines.set(path, []);
      lines.get(path).push(line.slice(1));
    }
  }
  return lines;
}

const DIFF_OPTS = [
  "--no-renames",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

// `diff` is the command head, e.g. ["diff-tree", "-r", p, c] or ["diff", "--cached"].
export function collectChanges(diff, { lines = true } = {}) {
  const run = (extra) =>
    git(["-c", "core.quotepath=false", ...diff, ...DIFF_OPTS, ...extra], { raw: true });
  const raw = run(["--raw", "-z"]).split("\0");
  const changes = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const letter = raw[i].trim().split(" ").pop()[0];
    changes.push({
      status: letter === "A" || letter === "D" ? letter : "M",
      path: raw[i + 1],
      added: 0,
      removed: 0,
      addedLines: [],
    });
  }
  const byPath = new Map(changes.map((ch) => [ch.path, ch]));
  for (const rec of run(["--numstat", "-z"]).split("\0")) {
    const m = /^(\S+)\t(\S+)\t(.*)$/s.exec(rec);
    const ch = m && byPath.get(m[3]);
    if (!ch) continue;
    ch.added = m[1] === "-" ? Infinity : Number(m[1]);
    ch.removed = m[2] === "-" ? Infinity : Number(m[2]);
  }
  if (lines && changes.length) {
    for (const [path, added] of parsePatch(run(["-p", "-U0"]))) {
      const ch = byPath.get(path);
      if (ch) ch.addedLines = added;
    }
  }
  return changes;
}

export function commitChanges(c, opts) {
  return collectChanges(["diff-tree", "-r", c.parents[0] ?? EMPTY_TREE, c.sha], opts);
}

// One cat-file call for every path, so the hook stays fast on large commits.
export function baseHasFn(base, paths) {
  const list = [...new Set(paths)].filter((p) => !p.includes("\n"));
  if (!list.length) return () => false;
  const out = git(["cat-file", "--batch-check"], {
    input: list.map((p) => `${base}:${p}`).join("\n") + "\n",
  }).split("\n");
  const has = new Set(list.filter((_, i) => !out[i].endsWith(" missing")));
  return (path) => has.has(path);
}

function runNode(script, args) {
  const file = NodePath.join(REPO, script);
  if (!NodeFS.existsSync(file)) return null;
  // Child stdout goes to stderr, so stdout keeps only grep-able law lines.
  return (
    NodeChildProcess.spawnSync(process.execPath, [file, ...args], {
      cwd: REPO,
      stdio: ["ignore", 2, 2],
    }).status ?? 1
  );
}

function readAt(ref, file) {
  return git(["cat-file", "blob", `${ref}:${file}`], { raw: true, allowFail: true });
}

export function subjectFromMessage(text) {
  return (
    text
      .split("\n")
      .find((l) => l.trim() !== "" && !l.startsWith("#"))
      ?.trim() ?? ""
  );
}

const featuresOf = (commits) => new Set(commits.filter(forkLike).map(featureOf));

// `git commit --fixup` writes these prefixes; `rebase --autosquash` removes them. A range keeps rejecting them.
const AUTOSQUASH = /^(?:(?:fixup|squash|amend)! )+/;

function runStaged(msgFile, policy) {
  const subjectLine = subjectFromMessage(
    NodeFS.readFileSync(NodePath.resolve(process.cwd(), msgFile), "utf8"),
  );
  const base = mergeBase("HEAD", trunkRef(policy));
  const changes = collectChanges(["diff", "--cached"]);
  const merging = git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], { allowFail: true }) !== null;
  const commit = {
    sha: null,
    subject: subjectLine,
    parentCount: merging ? 2 : 1,
    ...parseSubject(subjectLine.replace(AUTOSQUASH, ""), policy),
    changes,
  };
  const ctx = {
    policy,
    baseHas: baseHasFn(
      base,
      changes.map((ch) => ch.path),
    ),
    readNew: (_, path) => readAt("", path),
    features: featuresOf([...stack(base, "HEAD", policy), commit]),
    mode: "staged",
    isLast: true,
    runProve: () => runNode("fork/tools/prove.mjs", ["--quick"]),
  };
  return {
    count: 1,
    failures: checkCommit(commit, ctx).map((f) => ({ ...f, sha: null })),
    info: [],
  };
}

function runRange(spec, policy) {
  const m = /^(.+?)\.\.(.+)$/.exec(spec);
  if (!m) throw new Error(`bad range: ${spec}`);
  const a = resolve(m[1]);
  const b = resolve(m[2]);
  const merges = new Set(
    git(["rev-list", "--merges", `${a}..${b}`])
      .split("\n")
      .filter(Boolean),
  );
  const commits = stack(a, b, policy).map((c) => ({
    sha: c.sha,
    parents: c.parents,
    subject: c.subject,
    parentCount: merges.has(c.sha) ? Math.max(2, c.parents.length) : c.parents.length,
    class: c.class,
    feature: c.feature,
  }));
  for (const c of commits) c.changes = commitChanges(c);
  const baseHas = baseHasFn(
    a,
    commits.flatMap((c) => c.changes.map((ch) => ch.path)),
  );
  const failures = [];
  const features = featuresOf(commits);
  commits.forEach((c, i) => {
    const ctx = {
      policy,
      baseHas,
      readNew: (commit, path) => readAt(commit.sha, path),
      features,
      mode: "range",
      isLast: i === commits.length - 1,
      runRegen: (sha) => runNode(policy.generated.generator, ["--check", sha]),
    };
    failures.push(...checkCommit(c, ctx).map((f) => ({ ...f, sha: c.sha })));
  });
  failures.push(...protocolRule({ policy, a, b, readFile: readAt }).map((f) => ({ ...f, sha: b })));
  failures.push(...removableRule({ policy, a, commits }));
  // Debt is distance (law 7): trunk commits that `a` lacks. Not the `upstream(...)` commits (law 8).
  const behind = git(["rev-list", "--count", `${a}..${trunkRef(policy)}`]);
  return {
    count: commits.length,
    failures,
    info: [`law ${policy.laws.debt} debt: ${behind} trunk commits behind`],
  };
}

function main(argv) {
  const policy = loadPolicy();
  let result;
  if (argv[0] === "--staged" && argv[1] === "--msg" && argv[2]) result = runStaged(argv[2], policy);
  else if (argv[0] === "--range" && argv[1]) result = runRange(argv[1], policy);
  else {
    console.error("usage: check.mjs --staged --msg <file> | --range <a>..<b>");
    return 2;
  }
  for (const f of result.failures) {
    console.log(`law ${f.law} ${f.check}: ${f.sha ? f.sha.slice(0, 10) : "staged"} ${f.target}`);
  }
  for (const line of result.info) console.log(line);
  if (result.failures.length) return 1;
  console.log(`check: ok (${result.count} commits)`);
  return 0;
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
