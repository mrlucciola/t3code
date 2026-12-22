// Lists what the fork stack can drop or hand to trunk.
// Usage: node fork/tools/shrink.mjs [--head <ref>]
// Exit 1 if a commit is absorbed or a fork name overlaps trunk; upstream debt alone is information.
import * as NodeURL from "node:url";
import { git, loadPolicy, mergeBase, resolve, stack, trunkRef } from "./lib.mjs";

// policy.json has no keys for these checks: law 8 (give back), law 6 (visible boundary).
const LAW = { absorbed: 8, overlap: 6, upstream: 8 };

export function absorbed(trunk, head, base) {
  return git(["cherry", trunk, head, base])
    .split("\n")
    .filter((l) => l.startsWith("- "))
    .map((l) => l.slice(2));
}

// Feature names from fork subjects and from `<app-or-package>/src/fork/<feature>/` dirs at `head`.
export function features(commits, paths) {
  const names = new Set(commits.filter((c) => c.class === "fork").map((c) => c.feature));
  for (const p of paths) {
    const m = /^[^/]+\/[^/]+\/src\/fork\/([^/]+)\//.exec(p);
    if (m) names.add(m[1]);
  }
  return [...names].toSorted();
}

// Trunk uses a name if it has a fork home dir of that name, or if `fork_<name>` is a word outside
// `fork/` and the vendored `.repos/`.
export function overlaps(name, trunkPaths, grep) {
  const hits = [];
  const home = trunkPaths.find(
    (p) => p.startsWith(`fork/${name}/`) || p.includes(`/src/fork/${name}/`),
  );
  if (home) hits.push(`path ${home}`);
  const flag = `${loadPolicy().flagPrefix}${name}`;
  for (const hit of grep(flag)) hits.push(`word ${flag} in ${hit}`);
  return hits;
}

function gitGrep(trunk) {
  return (word) => {
    const out = git(
      ["grep", "-l", "-w", "-F", "-e", word, trunk, "--", ".", ":!fork/", ":!.repos/"],
      { allowFail: true },
    );
    return out ? out.split("\n").map((l) => l.slice(trunk.length + 1)) : [];
  };
}

function main(argv) {
  let head = "HEAD";
  if (argv[0] === "--head" && argv[1] && argv.length === 2) head = argv[1];
  else if (argv.length) {
    console.error("usage: shrink.mjs [--head <ref>]");
    return 2;
  }
  const policy = loadPolicy();
  const trunk = resolve(trunkRef(policy));
  const tip = resolve(head);
  const base = mergeBase(tip, trunk);
  const commits = stack(base, tip, policy);
  const bySha = new Map(commits.map((c) => [c.sha, c]));

  const gone = absorbed(trunk, tip, base);
  for (const sha of gone)
    console.log(
      `law ${LAW.absorbed} absorbed: ${sha.slice(0, 10)} ${bySha.get(sha)?.subject ?? ""}`,
    );

  const headPaths = git(["ls-tree", "-r", "--name-only", tip]).split("\n");
  const trunkPaths = git(["ls-tree", "-r", "--name-only", trunk]).split("\n");
  const grep = gitGrep(trunk);
  let overlapCount = 0;
  for (const name of features(commits, headPaths)) {
    for (const hit of overlaps(name, trunkPaths, grep)) {
      overlapCount++;
      console.log(`law ${LAW.overlap} overlap: ${name} ${hit}`);
    }
  }

  const upstream = commits.filter((c) => c.class === "upstream");
  for (const c of upstream)
    console.log(`law ${LAW.upstream} upstream: ${c.sha.slice(0, 10)} ${c.subject}`);
  console.log(
    `shrink: ${commits.length} commits, ${gone.length} absorbed, ${overlapCount} overlaps, ${upstream.length} upstream to hand to trunk`,
  );
  return gone.length || overlapCount ? 1 : 0;
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
