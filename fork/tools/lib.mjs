// Shared helpers for the fork tools. Node >= 24, no dependencies.
// Every tool reads git and fork/policy.json only, so a rerun sees the same inputs.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const { execFileSync } = NodeChildProcess;

export const REPO = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();

// Returns stdout. `raw` keeps trailing whitespace (file contents); `allowFail` returns null on a non-zero exit.
export function git(args, { input, env, raw = false, allowFail = false } = {}) {
  try {
    const out = execFileSync("git", ["-C", REPO, ...args], {
      encoding: "utf8",
      input,
      env: env ? { ...process.env, ...env } : process.env,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return raw ? out : out.trimEnd();
  } catch (error) {
    if (allowFail) return null;
    throw error;
  }
}

export function loadPolicy() {
  return JSON.parse(NodeFS.readFileSync(NodePath.join(REPO, "fork/policy.json"), "utf8"));
}

export function resolve(ref) {
  return git(["rev-parse", "--verify", `${ref}^{commit}`]);
}

export function mergeBase(a, b) {
  return git(["merge-base", a, b]);
}

// `**/` matches zero or more directories, `**` anything, `*` one path segment part.
// `{feature}` is replaced first, so a feature name never acts as a pattern.
export function globToRegExp(glob, vars = {}) {
  let g = glob;
  for (const [k, v] of Object.entries(vars)) g = g.replaceAll(`{${k}}`, v);
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      if (g[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

export function matchAny(path, globs, vars = {}) {
  return globs.some((g) => globToRegExp(g, vars).test(path));
}

// -> { class: "fork" | "upstream" | "invalid", feature: string | null }
export function parseSubject(subject, policy = loadPolicy()) {
  for (const cls of ["fork", "upstream"]) {
    const m = new RegExp(policy.subjects[cls]).exec(subject);
    if (m) return { class: cls, feature: m[1] };
  }
  return { class: "invalid", feature: null };
}

// Commits in base..head, oldest first.
export function stack(base, head, policy = loadPolicy()) {
  const out = git(["log", "--reverse", "--format=%H%x00%P%x00%s", `${base}..${head}`]);
  if (!out) return [];
  return out.split("\n").map((line) => {
    const [sha, parents, subject] = line.split("\0");
    return {
      sha,
      parents: parents.split(" ").filter(Boolean),
      subject,
      ...parseSubject(subject, policy),
    };
  });
}

export function trunkRef(policy = loadPolicy()) {
  return policy.trunkRef;
}
