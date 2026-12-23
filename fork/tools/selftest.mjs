// Proves each check of check.mjs catches a bad case and passes a good one.
// Commits are built with plumbing on top of the trunk ref: no refs, no work tree, a temp index only.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { rules } from "./check.mjs";
import { REPO, git, loadPolicy, resolve, trunkRef } from "./lib.mjs";

const policy = loadPolicy();
const SCRATCH = NodePath.join(REPO, ".tmp/fork-selftest");
NodeFS.mkdirSync(SCRATCH, { recursive: true });
const INDEX = NodePath.join(SCRATCH, "selftest.index");
const CHECK = NodePath.join(REPO, "fork/tools/check.mjs");
// Fixed identity and date, so a rerun writes the same objects.
const ID = {
  GIT_AUTHOR_NAME: "fork-selftest",
  GIT_AUTHOR_EMAIL: "fork-selftest@invalid",
  GIT_AUTHOR_DATE: "1700000000 +0000",
  GIT_COMMITTER_NAME: "fork-selftest",
  GIT_COMMITTER_EMAIL: "fork-selftest@invalid",
  GIT_COMMITTER_DATE: "1700000000 +0000",
};
const BASE = resolve(trunkRef(policy));

function stageInto(treeish, files) {
  const env = { GIT_INDEX_FILE: INDEX };
  git(["read-tree", treeish], { env });
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      git(["update-index", "--force-remove", "--", path], { env });
    } else {
      const blob = git(["hash-object", "-w", "--no-filters", "--stdin"], { input: content });
      git(["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], { env });
    }
  }
}

// files: {path: content | null}; null deletes. The tree starts from `parents[0]`.
function commit(parents, subject, files = {}) {
  stageInto(parents[0], files);
  const tree = git(["write-tree"], { env: { GIT_INDEX_FILE: INDEX } });
  return git(["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", subject], {
    env: ID,
  });
}

const at = (path) => git(["cat-file", "blob", `${BASE}:${path}`], { raw: true });

function childEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  if (!extra.GIT_INDEX_FILE) delete env.GIT_INDEX_FILE;
  return env;
}

function runCheck(args, extraEnv) {
  const r = NodeChildProcess.spawnSync(process.execPath, [CHECK, ...args], {
    cwd: REPO,
    env: childEnv(extraEnv),
    encoding: "utf8",
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

let failed = 0;
function report(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failed++;
}

// expect: null = must pass; otherwise the "law N check" prefix and an optional target part.
function expectRange(name, tip, expect, targetPart = "") {
  const { code, out } = runCheck(["--range", `${BASE}..${tip}`]);
  if (expect === null) {
    report(name, code === 0 && out.includes("check: ok"), code === 0 ? "" : out.trim());
    return;
  }
  const want = `law ${policy.laws[expect]} ${expect}:`;
  const hit = out.split("\n").some((l) => l.startsWith(want) && l.includes(targetPart));
  report(name, code === 1 && hit, hit ? "" : `exit ${code}: ${out.trim()}`);
}

const add = (f) => commit([BASE], "fork(x): add a file", { [f]: "x\n" });

// subject
expectRange(
  "subject bad",
  commit([BASE], "add a thing", { "fork/invalid/a.txt": "a\n" }),
  "subject",
);
expectRange("subject good", add("fork/x/a.txt"), null);

// merge
{
  const p1 = commit([BASE], "fork(x): add a", { "fork/x/a.txt": "a\n" });
  const p2 = commit([BASE], "fork(x): add b", { "fork/x/b.txt": "b\n" });
  expectRange("merge bad", commit([p1, p2], "fork(x): merge", { "fork/x/b.txt": "b\n" }), "merge");
  expectRange("merge good", commit([p1], "fork(x): add b", { "fork/x/b.txt": "b\n" }), null);
}

// home
expectRange("home bad", add("apps/web/src/foo.ts"), "home", "apps/web/src/foo.ts");
expectRange("home good", add("apps/web/src/fork/x/foo.ts"), null);
expectRange(
  "home good tooling",
  commit([BASE], "fork(tooling): add hook", { "fork/tools/x.mjs": "x\n" }),
  null,
);

// closed
expectRange(
  "closed bad",
  commit([BASE], "fork(x): touch agents", { "AGENTS.md": at("AGENTS.md") + "// fork(x)\n" }),
  "closed",
  "AGENTS.md",
);
expectRange("closed good", add("fork/x/package.json"), null);

// migration
expectRange(
  "migration bad",
  commit([BASE], "upstream(db): add a migration", {
    "apps/server/src/persistence/Migrations/999_Fork.ts": "x\n",
  }),
  "migration",
);
expectRange("migration good", add("fork/x/persistence/a.ts"), null);

// addOnly
expectRange(
  "addOnly bad",
  commit([BASE], "fork(x): edit readme", { "README.md": at("README.md") + "hello\n" }),
  "addOnly",
  "README.md",
);
expectRange(
  "addOnly good",
  commit([BASE], "fork(x): register", {
    "README.md": at("README.md") + 'import "./fork/x/index";\n',
  }),
  null,
);
// The marker must sit on a line that calls the feature, not on trunk code that only carries the comment.
{
  const main = "apps/web/src/main.tsx";
  expectRange(
    "addOnly bad (comment marker on trunk code)",
    commit([BASE], "fork(x): register", {
      [main]: at(main) + "export const off = 1; // fork(x)\n",
    }),
    "addOnly",
    main,
  );
  expectRange(
    "addOnly bad (path marker outside a string)",
    commit([BASE], "fork(x): register", {
      [main]: at(main) + "export const off = 1; // ./fork/x/\n",
    }),
    "addOnly",
    main,
  );
  expectRange(
    "addOnly good (import and call)",
    commit([BASE], "fork(x): register", {
      [main]:
        at(main) + 'import { registerX } from "./fork/x/register";\nregisterX(); // fork(x)\n',
    }),
    null,
  );
  expectRange(
    "addOnly bad (call then trunk code)",
    commit([BASE], "fork(x): register", {
      [main]:
        at(main) +
        'import { registerX } from "./fork/x/register";\nregisterX(); off = true; // fork(x)\n',
    }),
    "addOnly",
    main,
  );
  expectRange(
    "addOnly bad (path string then trunk code)",
    commit([BASE], "fork(x): register", {
      [main]: at(main) + 'import "./fork/x/index"; off = true;\n',
    }),
    "addOnly",
    main,
  );
  expectRange(
    "addOnly good (JSX element)",
    commit([BASE], "fork(x): register", {
      [main]:
        at(main) + 'import { XPanel } from "./fork/x/panel";\n<XPanel mode="a" /> // fork(x)\n',
    }),
    null,
  );
  // Arguments, JSX attribute values and path-string statements must not assign or update.
  const registered = (line) =>
    commit([BASE], "fork(x): register", {
      [main]:
        at(main) +
        'import { registerX, XPanel } from "./fork/x/register";\n' +
        line +
        " // fork(x)\n",
    });
  expectRange(
    "addOnly bad (assignment in arguments)",
    registered("registerX(off = true);"),
    "addOnly",
    main,
  );
  expectRange(
    "addOnly bad (update in arguments)",
    registered("registerX(count++);"),
    "addOnly",
    main,
  );
  expectRange(
    "addOnly bad (assignment in JSX attribute)",
    registered("<XPanel on={off = 1} />"),
    "addOnly",
    main,
  );
  expectRange(
    "addOnly bad (assignment of a path string)",
    registered('config.entry = "./fork/x/main";'),
    "addOnly",
    main,
  );
  expectRange(
    "addOnly good (call with arguments)",
    registered('registerX({ mode: "a=b" }, (e) => e.n >= 1);'),
    null,
  );
  expectRange(
    "addOnly good (JSX attributes)",
    registered('<XPanel mode="a" on={(v) => v === 1} {...props} />'),
    null,
  );
  expectRange(
    "addOnly good (declaration with a path string)",
    registered('const XLazy = lazy(() => import("./fork/x/panel"));'),
    null,
  );
}

// generated
const tailSubject = `fork(${policy.generated.feature}): regenerate`;
expectRange(
  "generated bad (non-tail touches package.json)",
  commit([BASE], "fork(x): edit pkg", { "package.json": at("package.json") + "\n" }),
  "generated",
  "package.json",
);
{
  const tail = commit([BASE], tailSubject, { "package.json": at("package.json") + "\n" });
  expectRange(
    "generated bad (tail not last)",
    commit([tail], "fork(x): add a", { "fork/x/a.txt": "a\n" }),
    "generated",
    "tail not last",
  );
  const generator = NodePath.join(REPO, policy.generated.generator);
  if (!NodeFS.existsSync(generator))
    console.log("SKIP generated good (tail last): skipped (regen.mjs missing)");
  else {
    const { regenFromRef } = await import(generator);
    expectRange(
      "generated good (tail last)",
      commit([BASE], tailSubject, { "package.json": regenFromRef(BASE).text }),
      null,
    );
  }
}
expectRange("generated good (no tail)", add("fork/x/a.txt"), null);

// protocol
{
  const { file, pattern } = policy.protocol;
  const text = at(file);
  const m = new RegExp(pattern).exec(text);
  const bumped = text.replace(m[0], m[0].replace(m[1], String(Number(m[1]) + 1)));
  expectRange(
    "protocol bad",
    commit([BASE], "upstream(proto): bump", { [file]: bumped }),
    "protocol",
  );
  expectRange(
    "protocol good",
    commit([BASE], "upstream(docs): note", { "docs/fork-selftest.md": "x\n" }),
    null,
  );
}

// removable: B edits a file that A added, so A cannot be dropped alone.
{
  const a = commit([BASE], "fork(a): add f", { "fork/a/f.txt": "one\n" });
  expectRange(
    "removable bad",
    commit([a], "fork(b): edit a's file", { "fork/a/f.txt": "two\n" }),
    "removable",
    " a",
  );
  expectRange("removable good", commit([a], "fork(b): add g", { "fork/b/g.txt": "g\n" }), null);
  // B imports A without editing it: the replay without A applies, but B no longer builds.
  const a2 = commit([BASE], "fork(a): add f", { "fork/a/f.ts": "export const f = 1;\n" });
  expectRange(
    "removable bad (B imports A)",
    commit([a2], "fork(b): use a", { "fork/b/g.ts": 'import { f } from "../a/f";\n' }),
    "removable",
    "b -> a",
  );
}

// fixup!: the hook accepts an autosquash subject; a range still rejects it until it is squashed.
expectRange(
  "subject bad (fixup in a range)",
  commit([BASE], "fixup! fork(x): add a file", { "fork/x/a.txt": "a\n" }),
  "subject",
);

// prove: the rule with a stub runner.
{
  const change = (path) => ({ status: "M", path, added: 1, removed: 0, addedLines: ["x"] });
  const c = {
    sha: null,
    subject: "upstream(c): x",
    parentCount: 1,
    class: "upstream",
    feature: "c",
    changes: [change("packages/contracts/src/x.ts")],
  };
  let calls = 0;
  const ctx = (code) => ({
    policy,
    mode: "staged",
    isLast: true,
    baseHas: () => true,
    runProve: () => (calls++, code),
  });
  const bad = rules.prove(c, ctx(1));
  report(
    "prove bad",
    bad.length === 1 && bad[0].law === policy.laws.prove && bad[0].check === "prove",
    JSON.stringify(bad),
  );
  report("prove good", rules.prove(c, ctx(0)).length === 0);
  calls = 0;
  rules.prove({ ...c, changes: [change("apps/web/src/a.ts")] }, ctx(1));
  rules.prove(c, { ...ctx(1), mode: "range" });
  report("prove good (no trigger, range mode)", calls === 0, `runner calls ${calls}`);
}

// staged mode: temp index = HEAD tree + one change; GIT_INDEX_FILE goes to the child.
{
  const msg = NodePath.join(SCRATCH, "selftest.msg");
  const staged = (name, subjectLine, expect) => {
    stageInto("HEAD", { "fork/x/staged.txt": "s\n" });
    NodeFS.writeFileSync(msg, `# comment\n\n${subjectLine}\n\nbody\n`);
    const t0 = performance.now();
    const { code, out } = runCheck(["--staged", "--msg", msg], { GIT_INDEX_FILE: INDEX });
    const ms = Math.round(performance.now() - t0);
    if (expect === null)
      report(
        name,
        code === 0 && out.includes("check: ok (1 commits)"),
        `${ms} ms${code ? `: ${out.trim()}` : ""}`,
      );
    else {
      const want = `law ${policy.laws[expect]} ${expect}: staged`;
      report(name, code === 1 && out.includes(want), code === 1 ? "" : out.trim());
    }
  };
  staged("staged bad", "add a thing", "subject");
  staged("staged good", "fork(x): add a staged file", null);
  staged("staged good (fixup)", "fixup! fork(x): add a staged file", null);
  staged("staged bad (fixup of a bad subject)", "fixup! add a thing", "subject");
}

console.log(failed ? `selftest: ${failed} failed` : "selftest: ok");
process.exitCode = failed ? 1 : 0;
