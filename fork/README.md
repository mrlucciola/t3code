# Fork

This fork of T3 Code is a small stack of commits on top of trunk, and the tools in `fork/tools/` check that stack.

## Laws

1. Trunk is the product. The fork is a guest. If a fork design fights trunk, the fork design changes.
2. Every fork change is removable: it can be dropped, switched off or handed to trunk without touching the others.
3. Add, never alter. The fork does not change the meaning, shape or name of anything trunk owns: code, data, wire or stored state.
4. A client the fork did not build must keep working against a fork server. Fork features may be absent there. They may never cause a failure there.
5. User data outlives the fork. A database touched by the fork must still open under trunk. Losing fork-only data on the way back is acceptable.
6. The boundary is visible from names, location and history alone.
7. Distance from trunk is a debt that compounds. Sync small and often. A hard sync means a fork change broke a law; fix that change, not the merge.
8. Give back what is general. The fork carries only what is truly its own.
9. A machine checks what a machine can check, at the moment of the mistake.
10. Proof beats belief. A claim of compatibility counts only when something ran and could have failed.

Order on conflict: 4 and 5 first, then 1, 2, 3 and 7, then the rest.

## Stack

The commit subject sets the class of each commit. From bottom to top, the stack on trunk is:

- `upstream(<topic>): ...` commits hold changes that trunk should take.
- `fork(<feature>): ...` commits hold what is only the fork's own.
- `fork(env-bun): ...` is the generated tail. It holds only `package.json`, and it is always the last commit. `bun.lock` is local and ignored.

Fork code lives in `fork/<feature>/` and `<app-or-package>/src/fork/<feature>/`. A fork feature flag has the name `fork_<feature>`, and only the server reads it.

## Routine

Run each command from the repository root.

- `own`: `node fork/tools/own.mjs [--json]` lists the files the fork adds and the trunk files it touches.
- `sync`: `node fork/tools/sync.mjs [--dry-run]` replays the stack on `refs/heads/trunk`, rebuilds the tail, then runs `check` and `prove`. `git fetch trunk` does not move `refs/heads/trunk`. Before `sync`, move it to the target that you pick, `trunk/main` or a nightly tag: `git update-ref refs/heads/trunk <target>`. `sync` prints a warning when `refs/heads/trunk` lacks commits of `refs/remotes/trunk/main`.
- `sync-test`: `node fork/tools/sync-test.mjs` runs `sync` in a throwaway clone and checks the refs, tags and work tree that it leaves.
- `shrink`: `node fork/tools/shrink.mjs` lists absorbed commits, fork names that trunk uses, and `upstream(...)` commits to give back.
- `new-feature`: `node fork/tools/new-feature.mjs <feature> <package-dir>...` creates `<package-dir>/src/fork/<feature>/` with a `fork_<feature>` flag reader.
- `prove`: `node fork/tools/prove.mjs [--quick] [--keybindings <file>]` runs trunk's code against the fork's wire data, database and, if given, a real `keybindings.json` (read as a copy).
- `check`: `node fork/tools/check.mjs --range trunk..HEAD` checks each stack commit against the laws.

If `sync` reports a conflict, or `shrink` reports an item, follow `fork/skills/fork-sync/SKILL.md`.

## Checks

`check.mjs` prints each failure as `law N <check>: <sha> <target>`. The laws come from `policy.json` `laws`.

| Check       | Law |
| ----------- | --- |
| `subject`   | 6   |
| `merge`     | 6   |
| `home`      | 6   |
| `closed`    | 3   |
| `addOnly`   | 3   |
| `migration` | 5   |
| `generated` | 2   |
| `removable` | 2   |
| `protocol`  | 4   |
| `prove`     | 10  |
| `debt`      | 7   |

`.vite-hooks/commit-msg` runs `node fork/tools/check.mjs --staged --msg "$1"` on each commit. `core.hooksPath` is the relative path `.vite-hooks/_`, so each checkout runs its own hook files. A checkout without `.vite-hooks/_` runs no hooks. A branch without `.vite-hooks/commit-msg`, such as trunk, skips the law check.

## Operator steps

Only the operator does these steps, because agents have no network access and do not push.

1. Push the `fork-backup/*` tag that points at `origin/patch`, the commit that the push replaces, with `git push origin <tag>`. `sync` makes this tag when the new head does not contain `origin/patch`. Then push the branch with `git push --force-with-lease=patch:<that commit> origin patch`. Then delete the other local `fork-backup/*` tags, because they point at heads that nobody pushed.
2. Run `./node_modules/.bin/vp config` to install the git hooks. Then make sure that `.vite-hooks/commit-msg` still exists.
3. Keep `bun.lock` in `.git/info/exclude`. `bun install` makes it locally, and the fork does not track it.
