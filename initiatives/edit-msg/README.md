# Edit a previous user message — planning notes

Status: planning survey (2026-12-08). Not a decision record; nothing here is committed product
guidance. Path references are repo-relative and were verified against the tree on this date.
Downstream artifacts: [PRD.md](PRD.md), [PLAN.md](PLAN.md), [EPIC.md](EPIC.md) (drafts; the
PRD takes the defaults this survey left open — check its Decisions section).

Request: "user can edit the text of a previous message they sent."

## Headline

Roughly 80% of this already ships. Web has **Edit from here**: a button on each user-sent message
that rewinds chat (and optionally files) to before that message and puts the original prompt and
attachments back in the composer. What does **not** exist is the non-destructive half of the
request: preserving the old branch, showing the new iteration as default, and continuing from
either branch. The delta is therefore "branch, not rewind" — and the fork machinery
(`thread.fork`, `thread.merge_back`, side chats) already implements almost all of it.

## What exists today (evidence)

Destructive edit — "Edit from here":

- Button on user messages: `apps/web/src/components/chat/TimelineUserMessageRow.tsx:1251`;
  confirm dialog ("Revert and keep changes" / "Revert files too") in
  `apps/web/src/components/chat/ChatOverlayHosts.tsx:250-298`. The web flow lives in
  `apps/web/src/components/chat/useTimelineRewind.ts:97` and sends
  `checkpoint.rollback { checkpointId, scopeId, restoreFiles }`
  (`packages/contracts/src/orchestrationV2.ts:3909`, dispatched by
  `packages/client-runtime/src/operations/commands.ts:1103`).
- Execution: `apps/server/src/orchestration-v2/CheckpointRollbackService.ts:149` —
  provider conversation rewind via adapter `rollbackThread`
  (`packages/provider-core/src/server/ProviderAdapter.ts:673` — target is `thread_start` or
  `provider_turn`, carrying the run's original message), files restored from hidden Git refs
  under `refs/t3/checkpoints/…` (`apps/server/src/storageCleanup.ts:2154`), following runs and
  nodes marked `rolled_back`, following checkpoints marked `stale` and their refs deleted.
- History stays truthful: runs that were rolled back remain in projections as facts with status
  `rolled_back`; live timeline queries filter them
  (`apps/server/src/orchestration-v2/ProjectionStore.ts:2726`). Events are append-only and never
  rewritten at runtime; old events are pruned to a bounded replay window, so projections, not the
  log, carry history (`docs/internals/01_architecture.md`, "Durable intent and side effects").
  There is no `message.updated` for user text. **Do not introduce in-place message text rewrite**:
  beyond the audit argument, the provider CLI owns the live transcript (T3 resumes/forks by native
  session id; stored `OrchestrationV2ConversationMessage` rows are a mirror), so rewriting stored
  user text would change nothing in what the model actually sees next turn.
- Context purity is capability-gated and real: adapters that cannot roll back their conversation
  are rejected before any file is touched
  (`docs/internals/03_providers.md`, `apps/server/src/orchestration-v2/UserFacingErrors.ts:62`).
  Claude rollback = SDK `forkSession` keeps the original JSONL and switches to a new session id
  (`apps/server/src/claudeHistoryWorker.ts:25`); Codex rewind is a rollback with resume.
- Caveats users hit today: steering messages sent during a run are separate messages and are
  discarded with everything after the target (not returned to the composer);
  file restore is refused unless the thread's workspace is isolated
  (`apps/server/src/orchestration-v2/CheckpointRestoreSafety.ts:23`, enforced at
  `CheckpointRollbackService.ts:346`); when the provider lacks `canRollbackThread` the UI tells
  the user to "Start a new thread instead" (`useTimelineRewind.ts:113`).

Branching machinery (what the non-destructive edit would reuse):

- Command `thread.fork` with `sourcePoint: { type: "run", runId }` or `{ type: "latest_stable" }`;
  client helpers `forkThreadFromRun` and `forkSideChat`
  (`packages/client-runtime/src/operations/commands.ts:1169,1188`). Per-message fork UI exists on
  assistant items (`canForkProjectedAssistantItem`,
  `packages/client-runtime/src/state/threadWorkflows.ts:243`); its action forks, waits for the
  target shell, then navigates — it does not send anything
  (`apps/web/src/components/chat/useTimelineRewind.ts:187-232`). Side chat is the same primitive
  plus auto-send, with socket-loss resend and cleanup of the empty fork if the send fails
  (`apps/web/src/components/chat/useSideChat.ts:71-114`) — exactly the composition an
  edit-and-branch needs.
- Server plan: `apps/server/src/orchestration-v2/ThreadForkService.ts:77` — new thread with
  `lineage { parentThreadId, rootThreadId, relationshipToParent: "fork" }`, `forkedFrom` run, and a
  `ContextTransfer` (`type: "fork"`). Strategies: `native_fork`, `portable_context`,
  `delta_context`, `fork_delta_context`, `checkpoint_context`
  (`packages/contracts/src/orchestration-v2.ts:280-296`).
- Native fork at a turn boundary is first-class: `ProviderAdapterV2ForkThreadInput` carries
  `providerTurnId` plus the message that started that run
  (`packages/provider-core/src/server/ProviderAdapter.ts:693`). Kiro forks at a turn's prompt;
  Claude/Codex fork with no turn selected.
- Portable handoff (providers without native fork) rebuilds history as budgeted text:
  `apps/server/src/orchestration-v2/ContextHandoffDelivery.ts`,
  `packages/provider-core/src/server/handoffBudget.ts`. Handoff history excludes turns rolled back
  before the fork (`ProjectionStore.ts:2272`), so discarded context cannot leak into a branch.
- `thread.merge_back` exists (`packages/client-runtime/src/operations/commands.ts:1206`) with a
  `fork_delta_summary` strategy — "continue a branch, bring the result back" is already modeled.
- Composer slash commands are `model | side | btw | clear`
  (`apps/web/src/composer-logic.ts:29`); `/btw` is a pure alias of `/side`
  (`packages/shared/src/composerTrigger.ts:181-185`), and both start the hidden auto-sent
  side-chat fork at send time (`apps/web/src/components/chat/useComposerSend.ts:488`). There is
  **no `/fork` composer command** — what the request calls `/fork` is the timeline fork action
  (`onForkFromRun`, `useTimelineRewind.ts:187`).

Provider capability matrix (observed this pass):

| Adapter  | rollback           | fork | fork-from-turn | portable handoff |
| -------- | ------------------ | ---- | -------------- | ---------------- |
| Claude   | yes                | yes  | yes            | (native)         |
| Codex    | yes                | yes  | yes            | (native)         |
| pi       | yes                | yes  | yes            | yes              |
| opencode | yes                | yes  | yes            | yes              |
| kiro     | inherits ACP (yes) | yes  | yes            | inherits ACP     |
| cursor   | yes                | no   | no             | yes              |
| ACP      | yes                | no   | no             | yes              |
| muse     | no                 | no   | no             | yes              |

Notable: **branch-edit has better provider coverage than the existing destructive edit** — muse
cannot roll back (so Edit from here fails there) but can do a portable-fork branch. The ACP row
is a default: ACP servers that negotiate `session/fork` flip the generic adapter's fork flags
(`packages/provider-acp/src/server/adapter.ts:13195`), and generic ACP can only fork the session
head unless the flavor supports fork-at-prompt (`forkFromTurnMetaFor`, same file ~13203).

## Answering the considerations

**What to do with the previous output?**
Destructive path (today): runs become `rolled_back` facts, checkpoints go stale, files optionally
revert, provider conversation actually rewinds. Branch path (proposed): the old output stays a
live, continuable thread; nothing is marked stale; no provider rewind is needed at all.

**How do we make sure the previous response's context is excluded?**
Native fork/rollback truncates the provider's own conversation at the source point (provider-side
truth, not T3's mirror). Portable handoff rebuilds only messages up to the source point, budgeted,
excluding rolled-back turns, with coverage pointers for the agent to re-read the source thread if
needed. Both are already implemented for forks.

**Fork and preserve both branches / new iteration as default / continue from either branch?**
Model the branch as a thread (what forks already are), not as an in-thread DAG. After a branch-edit:
the fork thread opens as the new mainline; the original thread remains in the sidebar unchanged;
"continue the old branch" = open the original thread and keep chatting — it is already a working
thread, so this is free. Cross-links exist via lineage (`parentThreadLink`, `fork` timeline items,
`onOpenRelatedThread`). A per-message "N branches from here" popover and sidebar grouping by
`lineage.rootThreadId` are cheap discovery follow-ups, not prerequisites.

Rejected for v1: in-thread branching (git-style DAG inside one timeline). The workspace and
checkpoint sequence are linear per thread; two live branches in one thread need per-branch file
state, new projections, new wire shapes, and a timeline that renders alternatives. High cost, and
the fork primitive already gives users the same capability with visible, openable branches.

**Continue on a previous branch while going a different direction on the primary?**
Two already-open threads; nothing to design. Optionally `thread.merge_back` the branch delta into
the other — that is exactly its `fork_delta_summary` purpose.

**Relationship to `/fork`, `/side`, `/btw`?**
Reuse, don't re-invent: branch-edit is `forkThreadFromRun` at the turn boundary + auto-send of
the _edited_ text — side chat already proves the fork-wait-send composition (including retry and
cleanup), and the timeline fork button already resolves the source run. `/btw` is just `/side`,
so it needs no separate handling. Side-chat promotion (making a side chat the mainline) is
adjacent, and a guard already exists to prevent fork-promoting a side chat unintentionally
(`apps/web/src/components/ChatView.tsx:3977`); keep it a separate problem as the requester noted.

## Proposed shape (for discussion, not approved)

Add **"Edit & branch"** next to the existing "Edit from here":

1. User picks Edit & branch on their message → fork at that run's boundary
   (`sourcePoint: {type:"run"}`; server resolves native vs portable by capability), auto-send the
   edited text into the fork, navigate to the fork. Original thread untouched, with a visible link.
2. Keep the current destructive "Edit from here" unchanged for typo-fixes where the old answer has
   no value (cheaper: no new thread, no handoff tokens).
3. No new events, no new provider methods. New surface area is: composer prefill variant, one
   client-runtime workflow composing existing commands (or one thin server service if atomicity of
   fork+edit+send matters), UI entry points, i18n.

Design decisions this shape leaves open (resolved as defaults D1–D6 in
[PRD.md](PRD.md); operator overrides welcome):

1. Worktree policy. Forks inherit the source's worktree and branch
   (`ThreadForkService.ts:110`), so both "branches" share files. Fine for conversation-only
   divergence (side-chat precedent), wrong when the user expects two code directions. Option:
   allocate a managed worktree for edit-branches (the fork+`branch`+`workspaceStrategy`
   client-command path already exists). My default: share for v1, say so in the dialog copy.
2. Fork-before-turn vs fork-through-turn. "Edit prompt N" must fork _before_ turn N and send the
   edited text, not fork through turn N (which would include turn N's answer). `ForkThreadInput`
   carrying the starting message suggests the boundary is supported, and Claude accepts a
   resume-at-message cursor (`resumeSessionAt`, `Adapters/ClaudeAdapterV2.ts:1437,1854-1878`),
   but I have not verified every adapter lands on the same side of the boundary. Needs a
   per-adapter proof before scoping.
3. Naming and cleanup: `<title> fork` already appends; per-edit titles, and whether abandoned
   edit-branches auto-settle like side chats.
4. Surfaces: this stays web+desktop until a mobile rewind/branch entry exists — neither
   `apps/mobile` nor `apps/mobile-nitro` has any rollback/edit UI today (checked: no matches for
   revert/rewind/edit-from-here). Mobile parity is its own slice.
5. Steer caveat for branch path: forking before run N also strands steers of run N on the original
   thread (they are not editable carried-over). Decide: warn, or copy steers into the fork composer.

## Verification sketch (when built)

- Replay fixtures through real orchestrator/adapters per `docs/internals/15_testing.md`; extend
  `ThreadFork.execution.test.ts` style coverage for the pre-turn boundary per provider rather than
  new standalone files.
- Web scenario mirroring `scripts/scenarios/edit-from-here-keeps-thread-mention.e2e.ts`:
  edit & branch keeps the original thread intact, opens the fork, and the fork's first provider
  turn sees no post-target context (prove via handoff fixture, not live tokens).
- `vp run check:changed` before push; no repo-wide runs.

## Deliberately out of scope here

- Moving a side conversation into the main thread (requester's own separate-ticket note).
- Multi-branch timeline rendering inside one thread (option rejected above; revisit only if
  thread-as-branch proves insufficient in use).
