---
name: fork-sync
description: Make the fork-stack decisions that the fork tools cannot make. Use when `node fork/tools/sync.mjs` reports a conflict, when `node fork/tools/shrink.mjs` reports an item, or when you design a new fork feature.
---

# Fork sync

This skill covers 3 cases: a `sync` conflict, a `shrink` item, and a new fork feature. The laws, the stack shape and the commands are in `fork/README.md`. Read it first.

## Sync conflicts

`sync` exits 2 on a conflict and changes no ref or file. It prints the conflicted files of each commit.

- Rebuild the stack on trunk with `git rebase trunk`. At each stop, apply the rule for the class of the commit.
- If an `upstream(...)` commit conflicts, take trunk's structure and apply the commit's intent again at its smallest. Example: trunk moved a component to selector atoms, so add one selector, not the old object.
- If a `fork(...)` commit conflicts, it broke law 3. Redesign it as a registration line, a fork endpoint or a fork SQLite file. Do not hand-merge it.
- If the tail `fork(env-bun)` conflicts, take trunk's `package.json`, because `sync` builds the tail `package.json` again.
- After the rebase, run `node fork/tools/sync.mjs`. If it exits 0, give the operator the steps in `fork/README.md`, section Operator steps.

## Shrink items

- If trunk absorbed a change, drop the commit: `git rebase --onto <sha>^ <sha>`. Then run `node fork/tools/sync.mjs --regen-tail`.
- If a `fork(...)` change is general, reclassify it as `upstream(<topic>): ...` and move it below all `fork(...)` commits.
- If trunk uses a fork feature name or its `fork_<feature>` flag, compare the two. If trunk ships the same behavior, drop the fork feature. Otherwise, rename the fork feature.
- Keep each `upstream(...)` commit small, so that trunk can take it as one pull request (law 8).

## New fork features

- Start the feature with `node fork/tools/new-feature.mjs <feature> <package-dir>...`.
- Put all fork code in `fork/<feature>/` or `<package-dir>/src/fork/<feature>/`.
- If trunk code must call the feature, add a registration line: at most 2 added lines and 0 removed lines in the trunk file.
  - An import line holds `/fork/<feature>/` in its string, for example `import { registerX } from "./fork/x/register";`.
  - A call line names a binding imported from that path and ends with `// fork(<feature>)`, for example `registerX(); // fork(x)`.
  - Other code on the line fails `law 3 addOnly`, also when it carries the comment.
- Do not reference the home of another feature. `law 2 removable` rejects it, because the features can then not be dropped one at a time.
- Put fork wire data on a fork endpoint, not in `packages/contracts/**`.
- Put fork data in a fork SQLite file, not in `apps/server/src/persistence/**`.
- Read the `fork_<feature>` flag only on the server. A client that the fork did not build must keep working when the feature is on (law 4).

## Fork UI text

- Do not use `<T>`, `gt`, `msg` or `useGT` in fork code. This includes `msg` from `gt-i18n` in `apps/mobile-nitro`. `gt generate` scans all of `apps/*/src`, so `vp run i18n:check` fails. Its fix edits `apps/*/src/i18n/translations/*.json`, and `law 3 closed` rejects that edit.
- Do not write plain text in fork JSX. `t3code/no-untranslated-copy` rejects it in `apps/web/src`, `apps/mobile/src` and `apps/mobile-nitro/src`.
- Put the text of a feature in `<package-dir>/src/fork/<feature>/copy.json`, as `{ "<locale>": { "<key>": "<text>" } }`. Give every key an `en` value.
- Get the locale with `useLocale()`, then use `copy[locale]?.[key] ?? copy.en[key]`. `useLocale` holds no message, so `gt generate` adds no key. Import it from:
  - `gt-react` in `apps/web`;
  - `gt-react-native` in `apps/mobile`;
  - `apps/mobile-nitro/src/i18n/messages.ts` in `apps/mobile-nitro`.
- To prove it, run `vp run i18n:check` and `vp run check <package-dir>/src/fork/<feature>`. Both must exit 0, with no change to a catalog.
- A jsdom render test proved that the text follows a locale switch in `apps/web` and `apps/mobile-nitro`.
- The switch is unverified in `apps/mobile`. Its tests replace `gt-react-native` with `gt-react-native/testing`, and the real package needs `react-native`.

## Fences

- NEVER edit `fork/policy.json` to make a check pass. Change the fork commit instead.
- NEVER commit with `--no-verify` or `VP_GIT_HOOKS=0`. If the `commit-msg` hook fails, fix the commit that it names.
