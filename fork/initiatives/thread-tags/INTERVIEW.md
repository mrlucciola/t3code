# Thread tags — interview agenda

Status: open (2026-12-16). Evidence: [README.md](README.md).
Ask the questions in order. Each block depends on the one before it. Record each answer verbatim under its question. After the interview, write `PRD.md`, `PLAN.md` and `EPIC.md` in the format of [../edit-msg/](../edit-msg/).

Experiments settle the questions marked _(prototype)_. Do not ask the operator these questions; report the observed result.

## A. Why and how much

1. Describe the last three times you wanted a tag. What did you look for, and how did you find it in the end?
2. How many threads do you create per day? How many tags do you expect in total: about 5, 20 or 100?
3. Are tags only for finding threads, or also for status (for example `blocked`, `review`)? Status tags overlap with pin, snooze and settle.
4. Do tags replace any current tool (project scope, "Boring sidebar" folders, pin)? Or do they sit beside these tools?

## B. Identity and scope

5. Is a tag only a string, or does it need a color, a rename, a merge and a delete-everywhere? A color or a rename needs a new tag entity (README R4).
6. Should `Bug` and `bug` be the same tag? Today they are different (README R3).
7. Are tags per environment, shared across all your environments by name, or per project? (README R5)
8. Are the existing recording-hide tags (`hiddenThreadTags`) normal tags that show as chips, or a reserved hidden group? (README R2)

## C. Filtering

9. When two chips are on, do you want threads with both tags (AND) or either tag (OR)? Do you want a toggle between the two?
10. Should a tag filter combine with the search text and the project scope, or replace them?
11. Does a tag filter include archived threads and old settled threads? _(prototype: client-only completeness, README R1)_
12. Does a side chat or subagent appear when only its parent has the tag?
13. After a reload, should the filters stay on? Should another device see the same filters?
14. Where do the chips go: a row under the search box, `tag:` tokens in the search box, or a filter popover? _(prototype: compare two placements in the real client)_
15. Do you want a "no tag" chip for threads without a tag?

## D. Applying tags

16. Is the picker a popover at the thread header, a palette-style overlay, or both?
17. Which default shortcut do you want? Many obvious `t` and `l` combinations are taken (README "Keybindings").
18. Should you be able to tag many sidebar rows at once?
19. Should typing a new name create the tag at once, or only after a confirmation?
20. Should sidebar rows show their tags? On every row, on hover only, or never? Each choice changes row density.

## E. Automation and agents

21. Should agents be able to read, set and filter tags through MCP tools?
22. Should new threads get tags automatically: from the project, a scheduled task, the agent that created them, or a fork's parent?

## F. Surfaces and release

23. Mobile: are both mobile clients in v1, or is mobile a later slice? Today `apps/mobile-nitro` also does not apply the hide filter.
24. Is v1 web and desktop only, behind a Labs setting, or on for all users?
25. What single result after one week of use tells you this worked?
