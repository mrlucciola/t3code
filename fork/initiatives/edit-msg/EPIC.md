# Epic — Branch-preserving edit of sent messages

Status: draft epic in a folder, **not tracker items** (operator directive: no tickets).
Child of: [PRD.md](PRD.md) (goals G1–G5, decisions D1–D6), sequenced per [PLAN.md](PLAN.md).
Story numbers are local to this file (`EM-Sx`). Sizes: S ≤ ~half day, M ≤ ~2 days, L > 2 days
of focused work by one engineer; estimates are planning guesses, not commitments.

**Epic statement.** A user can re-send any earlier own message with edited text as a forked
thread, keeping the answered branch intact, with the new iteration open by default and the
source one click away, on every provider that can fork natively or by portable handoff.

**Epic exit criteria.** All AC of the PRD (AC-1..AC-7) evidenced; scenario green; capability
matrix committed as tests; `vp run check:changed` clean on the final head; destructive
"Edit from here" untouched; web+desktop walkthrough done by the integration owner. No ticket
references (folder artifacts are the record until the operator files tracker items).

---

EM-S0 · Boundary spike (M, gate for all)
Fork at run N−1 (and empty-head fork for message 1) must exclude the target run's prompt,
response, and steers — natively on claude/codex/pi/opencode/kiro, and by portable rebuild at an
arbitrary point on cursor/ACP/muse.
Done when: matrix + fixture notes appended to this folder; list of failing adapters (may be
"none"); S0 lead's resume-at-message check on Claude closed. Blocks: S1.

EM-S1 · Fork-then-send composition + server test matrix (M)
client-runtime: `editBranch` workflow = fork at resolved source point, resend-after-socket-loss,
wait shell, send edited text, discard empty fork on failed send (`onlyIfUnused`) — side-chat
pattern (`useSideChat.ts:71-114`, `commands.ts:1169-1204`). Server: extend
`ThreadFork.execution.test.ts`-style coverage for the EM-S0 boundaries per adapter.
Done when: AC-1 context half + AC-3 + AC-4 pass locally; no new events/RPC methods, or a
written amendment to PRD FR-10. Blocks: S2.

EM-S2 · Web UI (M)
"Edit & branch" entry on own user-message rows beside "Edit from here"; dialog copy per PRD
FR-2 (branch stays, shares worktree, context ends before this message); warn when the target
run has steers (FR-6); composer prefill reuses the rewind refill (text+attachments+mentions);
navigate to fork. Entry hidden unless the provider can fork by any strategy — capability read,
never provider name.
Done when: flow works in a real client walk-through on Replay (dev) and one real provider.
Depends: S1 (entry may be built dark in parallel).

EM-S3 · Lineage affordance (S)
Fork header shows "edited from <source thread>", one click both ways, using existing lineage
(`parentThreadLink` / fork timeline items) — no new data. Done when: AC-5 in scenario.
Depends: S2.

EM-S4 · i18n (S)
All new strings translated; `vp run i18n:generate` / `i18n:check`. Done when: AC-7. Depends: S2
(copy frozen).

EM-S5 · Scenarios + docs pass (S)
Web scenario for the happy path incl. steer warning (mirrors
`scripts/scenarios/edit-from-here-keeps-thread-mention.e2e.ts`); `docs/user` guidance checked/
updated for edit-vs-branch choice; no internals page. Done when: AC-1..AC-6 evidence in the
final report, existing edit-from-here scenarios untouched-green. Depends: S2, S3.

EM-S6 · Integrated proof + handoff (S)
Real web client walk: edit→branch→continue→open source→`thread.merge_back`; screenshots;
`vp run check:changed`; PR per repo conventions when the operator wants the change shipped.
Depends: S1–S5.

## Follow-ups (recorded, unplanned; per repo acceptance rules the epic closes without these)

- Per-branch managed worktrees (beyond D1).
- Sidebar grouping by `lineage.rootThreadId` / "N branches from here" popover.
- Steer carry-over into the branch composer.
- Mobile parity (needs a rewind/edit surface decision for both mobile apps first).
- Side-chat → mainline promotion (separate problem, guard at `ChatView.tsx:3977`).
- Abandoned edit-branch auto-settle (measure first, D6).
