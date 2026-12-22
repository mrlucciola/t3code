# PRD — Edit a previous message (branch-preserving edit)

Status: draft for operator review (2026-12-08). Evidence base: [README.md](README.md)
(survey, all claims verified there). Companion docs: [PLAN.md](PLAN.md), [EPIC.md](EPIC.md).
Not committed; no tracker items filed.

## Problem

Users routinely want to fix or re-aim a prompt they already sent. Web offers one shape today —
"Edit from here", a destructive rewind (chat + optionally files revert, prompt returns to the
composer). When the discarded answer had value — the agent changed files the user kept, the user
wants to compare two answers, or the user wants to pursue two corrections in parallel — the
destructive shape loses the branch, and on providers without conversation rollback
(muse; ACP/cursor users who chose "keep changes" still keep files but lose the chat branch) the
user has no in-product path at all short of manual forking.

## Users and context

Developers driving BYO-subscription agents in T3 Code on web/desktop, local or remote
environments, including long threads where a mid-thread correction matters and the answered
branch contains real work.

## Goals

- G1 — User can re-send an earlier own message with edited text **without losing the answered
  branch**: the original thread stays complete and continuable.
- G2 — The new iteration opens as the default view; the preserved branch stays discoverable and
  reachable in one action.
- G3 — The new iteration's provider context contains nothing after the edited message's turn:
  no old answer text, no steers of the discarded run.
- G4 — The feature degrades by declared capability, never by provider name, and covers strictly
  more providers than the destructive edit (portable handoff on fork-capable-in-any-strategy
  providers).
- G5 — File semantics are disclosed, not surprising: the user knows before acting that the
  branch shares the source thread's checkout (v1).

## Non-goals (v1)

- In-place rewrite of stored user message text (rejected: provider-owned transcript makes it a
  no-op for what the model sees; audit/projection model — README "History stays truthful").
- Multiple live branches inside one timeline (rejected: linear checkpoint/workspace model —
  README "Rejected for v1").
- Mobile (neither client has any rewind/edit surface today; parity is its own slice).
- Side-chat promotion to mainline (owner agreed separate problem).
- Branch grouping/popovers in the sidebar (follow-up after usage evidence).
- File-state branching per conversation branch (per-branch worktrees; see PRD D1).

## User stories

- US-1: As a user, I edit an earlier prompt and continue down a new path, and I can still open
  the original conversation and continue it. (G1, G2)
- US-2: As a user, I fix a mid-thread prompt without polluting the new run with the old answer
  or its steers. (G3)
- US-3: As a user on a provider that cannot rewind (muse, plain ACP), I can still branch-edit
  via portable context handoff, and I know the new branch starts from a rebuilt context. (G4)
- US-4: As a user whose kept files matter, I keep the current destructive "Edit from here"
  exactly as it behaves today. (unchanged behavior)
- US-5: As a user who finishes with a branch that went well, I can merge its summary back into
  the original thread using existing merge-back. (reuses `thread.merge_back`)

## Functional requirements

- FR-1 Menu entry "Edit & branch" on the user's own message rows (where "Edit from here" is),
  opening a composer prefilled with the original text, attachments, and mentions — same refill
  path as rewind.
- FR-2 Confirm dialog states: the original thread stays unchanged; the branch shares this
  thread's worktree/checkout and files are **not** duplicated or reverted
  (copy required, D1); the branch context ends before this message.
- FR-3 On confirm: fork at the boundary **before** the target run (source run N → fork point is
  run N−1, or empty-context fork for the first message), auto-send the edited text into the
  fork, navigate to the fork. Composition mirrors side chat (fork → wait shell → send), with
  socket-loss resend and discard-empty-fork-on-failure (`onlyIfUnused`).
- FR-4 Native path on `canForkFromTurn` adapters; portable `portable_context` otherwise; per
  spike S0 the fork excludes the target run's prompt and response on every supported adapter —
  capability-declared, adapter-proven (G4, README open decision 2).
- FR-5 The fork thread shows an "edited from <thread>" affordance linking to the source; the
  source thread shows the child fork link it already gets from lineage. (G2)
- FR-6 Steers belonging to the replaced run stay on the source thread; the dialog warns when
  the target run has steers. (v1 warning; carry-over is a follow-up.)
- FR-7 "Edit from here" (destructive rewind) is unchanged. Menu order: "Edit from here" first
  (cheap common case), "Edit & branch" second.
- FR-8 Fork title defaults to the existing `<title> fork` convention; the normal title job may
  rename it from the edited prompt. No new naming scheme in v1.
- FR-9 All new copy translated in `apps/web/src/i18n/translations` (`vp run i18n:generate`).
- FR-10 Wire/contract: no new events and no new RPC methods if existing `thread.fork` +
  turn-start compose suffices (side-chat precedent says yes). Any discovered need for a server
  composite command is a plan amendment, not an assumption.

## Acceptance criteria (per criterion: how proven)

- AC-1 (G1/G3): Web scenario: branch-edit from message 2 of 3 → original thread still shows
  all runs; fork opens; fork's first run's handoff/fork fixture contains no items after the
  fork point (replay fixture through real orchestrator/adapters per
  `docs/internals/15_testing.md`).
- AC-2 (G3): Scenario with a steer on the target run: fork context excludes the steer; dialog
  warning shown.
- AC-3 (G4): Matrix test in `ThreadFork.execution.test.ts` style for
  claude/codex/pi/opencode/kiro (native) and cursor/ACP/muse (portable) proving FR-4 boundaries;
  unsupported combinations rejected before side effects.
- AC-4 (G1 robustness): Kill socket between fork-committed and send → resend lands; failed send
  leaves no empty fork (`onlyIfUnused` discard, mirrors `useSideChat`).
- AC-5 (G2): From the fork, one click reaches the source thread and vice versa; verified in the
  scenario.
- AC-6 (US-4): Existing `scripts/scenarios/edit-from-here-*.e2e.ts` still pass untouched.
- AC-7 (FR-9): `vp run i18n:check` clean.

## Success measures (post-ship, observational)

- Adoption: branch-edit runs per active thread vs. destructive reverts; share of branch-edits
  followed by merge-back or by opening the source thread (evidence for/against the sidebar
  grouping follow-up).
- No regression in rollback failure-rate copy (destructive path untouched).

## Decisions taken (defaults; override any)

- D1 Worktrees: v1 branches **share** the source worktree/branch (fork inherits
  `worktreePath`/`branch`, `ThreadForkService.ts:110`). Consequence: the two conversations
  mutate the same files; dialog says so. Per-branch managed worktree is a scoped follow-up
  (fork client-command already accepts `branch` + `workspaceStrategy`).
- D2 Default action unchanged (destructive stays first) — the typo case must not get heavier.
- D3 Naming: existing `<title> fork` + title job (FR-8).
- D4 Mobile: explicitly out of v1.
- D5 Steers: warn, don't carry (FR-6).
- D6 No auto-settle/cleanup of abandoned edit-branches in v1; measure, then decide.

## Open questions (operator, before execution)

- Q1 Accept D1..D6 as defaults?
- Q2 Approve S0 (spike) as the first milestone — execution itself needs go-ahead; this PRD
  authorizes nothing by itself.
