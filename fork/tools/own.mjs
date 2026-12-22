// What the fork owns and what it touches, from git alone (HEAD and the trunk ref).
// `giveBack` counts `upstream(...)` commits in the stack: changes to hand to trunk (law 8).
// `behind` is the law 7 debt: trunk commits that the stack lacks.
import { baseHasFn, commitChanges } from "./check.mjs";
import { git, loadPolicy, mergeBase, stack, trunkRef } from "./lib.mjs";

export function own(policy = loadPolicy()) {
  const trunk = trunkRef(policy);
  const base = mergeBase("HEAD", trunk);
  const count = (range) => Number(git(["rev-list", "--count", range]));
  const owned = git([
    "diff-tree",
    "-r",
    "-z",
    "--no-renames",
    "--name-only",
    "--diff-filter=A",
    base,
    "HEAD",
  ])
    .split("\0")
    .filter(Boolean);
  const commits = stack(base, "HEAD", policy);
  const perCommit = commits.map((c) => ({ c, changes: commitChanges(c, { lines: false }) }));
  const baseHas = baseHasFn(
    base,
    perCommit.flatMap(({ changes }) => changes.map((ch) => ch.path)),
  );
  const touches = perCommit.flatMap(({ c, changes }) =>
    changes
      .filter((ch) => ch.status !== "A" && baseHas(ch.path))
      .map((ch) => ({
        path: ch.path,
        added: ch.added,
        removed: ch.removed,
        commit: c.sha,
        class: c.class,
      })),
  );
  return {
    mergeBase: base,
    behind: count(`HEAD..${trunk}`),
    ahead: count(`${trunk}..HEAD`),
    owned,
    touches,
    giveBack: commits.filter((c) => c.class === "upstream").length,
  };
}

const r = own();
if (process.argv.includes("--json")) {
  // Binary numstat is Infinity in memory; JSON has no Infinity, so print null.
  console.log(JSON.stringify(r, (_, v) => (v === Infinity ? null : v), 2));
} else {
  console.log(
    `merge-base ${r.mergeBase.slice(0, 10)} behind ${r.behind} ahead ${r.ahead} give-back ${r.giveBack}`,
  );
  console.log(`owned ${r.owned.length}`);
  for (const p of r.owned) console.log(`  ${p}`);
  console.log(`touches ${r.touches.length}`);
  for (const t of r.touches) {
    const n = (v) => (v === Infinity ? "bin" : v);
    console.log(`  ${t.commit.slice(0, 10)} ${t.class} ${t.path} +${n(t.added)} -${n(t.removed)}`);
  }
}
