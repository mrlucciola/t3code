# Plan — Edit & branch (branch-preserving message edit)

Status: draft (2026-12-08). Requirements: [PRD.md](PRD.md); evidence: [README.md](README.md).
A plan authorizes no execution. One integration owner sequences S0→S3; stories S1/S2 may run
parallel in separate worktrees once S0 lands. No tracker items filed (operator directive).

## Shape

Client-composed feature, zero new events, zero new RPC methods (PRD FR-10):

```
menu "Edit & branch" → resolve fork point (run N−1 | empty)
  → thread.fork(sourcePoint, title)            # existing command
  → resend-after-socket-loss wrapper           # side-chat precedent
  → wait target thread shell                   # side-chat precedent
  → start edited prompt on fork                # existing turn start
  → navigate to fork                           # fork-button precedent
```

Server already resolves native (`native_fork` at turn boundary) vs portable
(`portable_context`, budgeted, excludes `rolled_back` — README "Branching machinery"). No
provider adapter changes: capabilities exist and are already declared honestly
(README matrix). Rollback path untouched.

## Changes by surface

| Surface                | File(s)                                                                                                                                                                           | Change                                                                          |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| contracts              | none expected                                                                                                                                                                     | only if S0 shows `sourcePoint` for run N−1 / empty-head fork is under-expressed |
| server                 | tests only (`ThreadFork.execution.test.ts` extensions)                                                                                                                            | boundary matrix AC-3; integration test for fork-then-send exclusion             |
| client-runtime         | new `editBranch` workflow beside `forkSideChat` (`operations/commands.ts`) or in `state/threadCommands.ts` wiring                                                                 | fork→resend→wait-shell→send/discard composition                                 |
| web                    | `TimelineUserMessageRow.tsx` (menu entry), `ChatOverlayHosts.tsx` (dialog), `useTimelineRewind.ts` (host of both rewind and fork-from-run — natural home), composer prefill reuse | FR-1, FR-2, FR-3, FR-6                                                          |
| web lineage affordance | fork header "edited from …" via existing lineage/`parentThreadLink`                                                                                                               | FR-5                                                                            |
| i18n                   | `apps/web/src/i18n/translations/*` + `vp run i18n:generate`                                                                                                                       | FR-9                                                                            |
| docs                   | `docs/user/` mention in existing editing/rewind guidance (check current pages first); no `docs/internals/` page — behavior lives in code and the existing provider-capability doc | ship-time                                                                       |
| mobile                 | none (D4)                                                                                                                                                                         | —                                                                               |

## Milestones and dependencies

- S0 — **Boundary spike** (gates everything; adapter work parallelizable):
  per adapter (claude, codex, pi, opencode, kiro native; cursor, ACP, muse portable) prove with
  replay fixtures: fork at run N−1 yields a provider conversation containing runs ≤ N−1 and
  neither the target prompt, its response, nor its steers; portable handoff rebuilds at an
  arbitrary run point, not just head; empty-context fork covers editing message 1.
  Output: result matrix appended to this folder + list of adapters needing an adapter fix.
  If any adapter fails: it degrades to portable; if portable also fails at mid-thread points,
  that adapter is excluded in v1 (UI hides the entry via capability, never provider name).
  Known lead: Claude exposes a resume-at-message cursor (`resumeSessionAt`,
  `Adapters/ClaudeAdapterV2.ts:1437,1854-1878`).
- S1 — client-runtime workflow + server test matrix (depends S0).
- S2 — web UI: menu, dialog copy, prefill, navigation, steer warning (depends S1 for the
  command; copy/dialog can proceed in parallel behind a flag or unshipped entry).
- S3 — lineage affordance FR-5, i18n, scenario(s), `docs/user` pass, final
  `vp run check:changed` + targeted `vp test run` (depends S1+S2).

## Validation (cheapest representative first)

1. S0 fixtures on one native adapter (pi or opencode: cheap adapters, full capability) and one
   portable (muse: the provider where destructive edit fails today — proves the coverage claim).
2. One web scenario end-to-end (mirrors `edit-from-here-keeps-thread-mention.e2e.ts`) on the
   free `Replay (dev)` provider before expanding the matrix.
3. Manual integrated pass in the real web client per repo rules (`test-t3-app`), walking:
   edit→branch→continue→open source→merge-back.
4. Existing edit-from-here scenarios green unchanged (non-regression, AC-6).

## Risks

- R1 Boundary semantics differ per adapter (S0 exists to make this known before UI work; worst
  case shrinks v1 scope, PRD G4 degradation is the designed fallback).
- R2 Portable rebuild quality on very long threads (budget trims) — mitigated: dialog copy says
  "rebuilt context" on handoff providers; coverage pointers let the agent re-read the source
  thread. Measure post-ship.
- R3 Shared-worktree confusion (D1): mitigated by dialog disclosure; watch support/usage;
  per-branch worktree follow-up if it bites.
- R4 Wire/perf: one extra fork + send per user action; handoff already budgeted
  (`handoffBudget`). No new subscriptions or repainting. Low.
- R5 Contract drift: none intended; if FR-10 breaks (server composite needed), amend PRD/plan
  before building — clients/servers version independently.

## Explicitly not planned here

Side-chat→mainline promotion; sidebar branch grouping; per-branch worktrees; mobile parity;
steer carry-over. Each gets its own problem statement if taken up.
