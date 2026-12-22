# Thread tags — planning survey

Status: planning survey (2026-12-16), checked against HEAD `c9ec8a17be`. This survey is not a decision record.
The next step is an operator interview: [INTERVIEW.md](INTERVIEW.md). PRD, PLAN and EPIC follow after the interview, in the format of [../edit-msg/](../edit-msg/).

## Request (operator, verbatim summary)

- The user can filter threads by an additional filter, "tags".
- The user clicks a tag chip to toggle a filter. More than one chip can be on. The user sees the filters that are on.
- A keyboard shortcut toggles an "add/remove tags on the current thread" picker.
- In the thread view, an icon or element opens the same picker.
- The operator expects a family of features: data, storage and possibly a sidebar layout redesign. The flow must be refined in an interview.

## Headline

The data layer already exists. Nothing in the product can set a tag, show one or filter by one.
Commit `30654b3e91` (#29053, "tag threads and hide tagged threads while recording") added:

- `ThreadTag`: one line of trimmed text, 64 characters or fewer, matched by exact case (`packages/contracts/src/threadTags.ts:6-13`).
- `tags?` on the thread and on the thread shell. The shell is the per-thread summary that every client gets (`packages/contracts/src/orchestrationV2.ts:618`, `:2602`).
- The command `thread.tag.set { tag, tagged }`. It adds or removes one tag (`orchestrationV2.ts:3582`; decider `apps/server/src/orchestration-v2/Orchestrator.ts:5504-5513`).
- The event `thread.tags-updated` (`orchestrationV2.ts:2328`; server projection `ProjectionStore.ts:1133`; client projection `packages/client-runtime/src/state/orchestrationV2Projection.ts:346`).
- Server settings `hiddenThreadTags` and `hideTaggedThreads` (`packages/contracts/src/settings.ts:1546-1557`). When these are set, clients hide the tagged threads and their children, for example during a screen recording (`packages/client-runtime/src/state/threadTagFilter.ts`, `server.ts:1446`).

Tags live in `payload_json` of the thread projection, so they needed no migration. Only `runtimeLayer.test.ts:3735` sends `thread.tag.set`. No web, mobile, desktop or MCP code sends it.

The real scope is therefore client UX, search and agent access on top of an existing primitive. If the interview asks for tag colors, tag rename or a tag list per environment, a new entity is necessary.

## What exists on each surface

| Surface                      | Today                                                                                                                                                                                                                                                                                                                                                                                                                    | Gap for tags                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Web sidebar                  | `apps/web/src/components/Sidebar.tsx`. Sections: pinned, active, working, snoozed, settled (`Sidebar.logic.ts:207-241`). Search box `sidebar/SidebarThreadHeader.tsx:66-84`. Multi-select project scope combobox, click to pick one, shift-click to toggle, persisted in `useUiStateStore.sidebarProjectScopeKeys` (`Sidebar.tsx:1057,1208-1212,3265-3330`). Rows are not virtualized and use `content-visibility:auto`. | No chip row, no tag display on rows, no tag filter.                                                    |
| Web search                   | Client ranking over loaded shells: title, branch, project, environment, PRs (`packages/client-runtime/src/state/threadSearch.ts:297-372`). Server FTS over title, branch, PR, project and message text (`apps/server/src/orchestration-v2/ThreadSearch.ts`).                                                                                                                                                             | Neither side matches tags.                                                                             |
| Thread header                | Breadcrumb with the title. Click opens the thread action menu. F2 or double-click renames inline (`chat/ChatHeader.tsx:198-202,316-336`). No icon row.                                                                                                                                                                                                                                                                   | The "tag icon" needs a new header element. This is a layout decision.                                  |
| Thread actions               | One source for the menu and the palette: `threadActionMenu.logic.ts:176-360`, palette rows `CommandPaletteThreadActions.tsx:64-109`. Desktop renders the same items over generic context-menu IPC.                                                                                                                                                                                                                       | Add one action and three surfaces follow.                                                              |
| Keybindings                  | F2 rename (`c9ec8a17be`) is the template: `packages/contracts/src/keybindings.ts:44`, `packages/shared/src/keybindings.ts:140`, `KeybindingsSettings.logic.ts:548`, `ChatView.tsx` handler, `docs/user/keybindings.md`. Users can rebind.                                                                                                                                                                                | Taken: `mod+t` (right panel), `mod+shift+t`, `mod+alt+shift+t`, `mod+l`, `mod+shift+l`, `mod+shift+g`. |
| UI primitives                | `ui/combobox.tsx` has `multiple` with a chips anchor but exports no Chip component. `ui/badge.tsx` has a `label` variant with a color. The closest precedent for a picker is the issue label filter (`issue/IssueListFilterPickers.tsx:247-295`).                                                                                                                                                                        | A picker is mostly a composition of these parts.                                                       |
| Mobile (`apps/mobile`)       | Single-select environment and project pills (`ThreadListFilters.tsx:11-60`). Long-press row menu (`thread-list-v2-items.tsx:1250`). Applies the hide filter.                                                                                                                                                                                                                                                             | No tag UI.                                                                                             |
| Mobile (`apps/mobile-nitro`) | Filter chips through `filterGroup` (`ui/NavigationBar.tsx:305-334`). Long-press menu `ThreadListRow.tsx:1100`. Does **not** apply the hide filter (`state/threads.ts:57`).                                                                                                                                                                                                                                               | No tag UI. The hide filter is also missing.                                                            |
| MCP / agents                 | `t3_thread_update` (rename), `t3_thread_organize` (pin, snooze, settle, archive, unread), `t3_thread_list`, `t3_thread_search`.                                                                                                                                                                                                                                                                                          | None of them reads, sets or filters tags. A change to MCP tool text needs `evals/` runs.               |
| Docs                         | `docs/user/thread-sidebar.md` ("Sidebar layout and organization", "Find and reference work").                                                                                                                                                                                                                                                                                                                            | No mention of tags.                                                                                    |

## Blast radius

### The one fact v1 is safe because of

Fact: tag storage, the wire shape and the event already ship. A client-only v1 adds no event, no migration and no shell field.
Proof level: 2. I cited the source lines above. I did **not** run the code: `vp` was not on PATH in this session.
The cheapest proof is `vp test run apps/server/src/orchestration-v2/runtimeLayer.test.ts -t "applies lifecycle commands idempotently"`. That test sends `thread.tag.set` (`:3735`).

### Risks

- **R1 Incomplete filter at scale (likely, high cost).** The first shell snapshot leaves out archived threads and older settled threads (`docs/internals/16_performance-regressions.md:24-29,50-52`). A chip list and a filter computed from loaded shells will miss old tagged threads. The operator's main motive is scale, so a tag filter probably needs a server query (`ThreadSearch.ts`, `t3_thread_list`). That is a contract change.
- **R2 Collision with recording hide (possible, medium cost).** The hide filter matches the same tag strings. A user tag that is also in `hiddenThreadTags` hides that thread and its children while `hideTaggedThreads` is on. The design must decide if hide tags are normal tags or a reserved namespace.
- **R3 Case and identity (likely, low to medium cost).** Tags match by exact case. Without a vocabulary, `Bug` and `bug` become two chips. The picker must suggest existing tags, or a later normalization pass will rewrite stored data.
- **R4 Multi-tag edits are N commands (certain, low cost).** The command toggles one tag. A picker that changes three tags sends three events. Renaming a tag in all threads is N non-atomic commands. If the interview wants a tag rename, add a server command for it.
- **R5 Multi-environment merge (certain, design cost).** Tags live per environment. The client merges threads across environments (`threadShell.ts:801-812`). Chips from two environments that share a name merge by string or stay separate. This is a product choice.
- **R6 Wire and render cost (low).** Tags are already on each shell. Chips on every sidebar row add render cost to an unvirtualized list. Run `transferBudgetV2.integration.test.ts` if the shell changes.
- **R7 Version skew (unverified).** Servers older than 2026-11-01 reject `thread.tag.set`. I have not found how a client detects that the server supports it. The UI must gate on a capability, not hide errors.
- **R8 Permission (unverified).** Rename uses the generic `orchestration.dispatchCommand` path, checked on the client with `AuthOrchestrationOperateScope`. I have not checked how the server authorizes `thread.tag.set`. Guest links must not be able to tag.

### Cleared

- Mobile i18n: `apps/mobile-nitro` imports the `apps/mobile` translations (`apps/mobile-nitro/src/i18n/messages.ts:5-19`), so one string set covers both mobile clients.
- Desktop: thread actions travel as generic menu items, so a new action needs no desktop change. Unverified: icon handling in the native menu.
- Workflow-run tags (`WorkflowStore.ts:58`) and `task_folders` are separate concepts. They do not collide with thread tags.

## Design space (for the interview, not decided)

1. **Identity.** Free-text tags on threads only (exists), or a tag entity with a color, rename, merge and delete.
2. **Scope.** Per environment (as stored), global across environments (client merge by name), or per project.
3. **Filter logic.** Several chips combine with AND or OR. Also decide how chips combine with search text, the project scope, the sections, side chats and subagents, and archived threads.
4. **Filter state.** Per device and persisted (like the project scope), in the URL, or cleared on reload.
5. **Placement.** A chip row under the search box, `tag:` tokens in the search box, or a filter popover with a summary. Also: tags shown on sidebar rows, or not.
6. **Picker.** A popover combobox with create-on-type and a list of recent tags. Opened by a shortcut, a header icon, the action menu and the palette. A bulk tag action on a multi-select of sidebar rows.
7. **Automatic tags.** Tags on thread creation, from a project default, from a scheduled task or from an agent.
8. **Relation to existing organization.** Pin, snooze, settle, archive, project scope and the "Boring sidebar" project folders. Tags could replace some of these, or sit beside them.

## Sharpened brief (for the build agent, after the interview)

A senior product engineer would:

- Start from raw usage data, not opinion: thread counts per day, environment and project.
- Read the shapes of the old threads to find the tags users would really apply.
- Study 3 to 4 reference apps for tag UX (for example Linear labels, Gmail labels, Bear tags, GitHub labels). Record what each does with multi-select logic, creation and color.

Brief:

> Implement thread tags per the accepted PRD in `initiatives/thread-tags/`. Start from the existing primitive (`thread.tag.set`, `thread.tags-updated`, `ThreadTag`); do not add a parallel tag field.
> Before UI work, prototype the filter-completeness question: seed a copied `statev2.sqlite` with 5,000 threads, with tags on archived and old settled threads. Measure if a client-only filter finds them all. If it does not, add a server tag filter to `orchestration.searchThreads` and `t3_thread_list`, and recommend that path with the observed numbers.
> Prototype the picker and the chip row in the real web client on `Replay (dev)`. Compare two placements side by side with screenshots, and recommend one.
> Gate every entry point on a server capability. Cover web, desktop, both mobile clients, the command palette, keybindings, MCP tools (with `evals/` runs), i18n and `docs/user/thread-sidebar.md`.
> Prove each acceptance criterion with a scenario or a test that a reviewer can rerun.

Things that show the result is right without the author's word:

- The scenario harness (`vp run scenarios:prove`).
- `transferBudgetV2.integration.test.ts` for the wire budget.
- `evals/` for the MCP tool text.
- A filter-completeness count against the seeded database.
