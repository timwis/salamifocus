# Behaviour fixtures

Client-neutral examples of how the system behaves: given these records and this clock, expect this availability and these perspective contents, or, for a task that repeats, this next occurrence. They pin down rules that every client works out for itself offline, so the server tests, the web client and the Android client all run the same files. The clients share expected behaviour, not code.

Each file is one scenario with a list of `examples`.

```json
{
  "name": "What the example shows",
  "clock": "2026-11-16T09:00:00.000Z",
  "records": {
    "projects": [{ "id": "report", "name": "Quarterly report", "kind": "project", "folder_id": null, "position": "a0" }],
    "tasks": [{ "id": "compile", "title": "Compile the report", "project_id": "report", "parent_id": null, "position": "a0", "created_at": "…", "completed_at": null }]
  },
  "expect": {
    "unavailable": { "compile": [] },
    "perspectives": [{ "perspective": "projects", "selection": ["report"], "groups": [{ "id": "report", "tasks": [{ "id": "compile", "depth": 1 }] }] }]
  }
}
```

- **`clock`** is the time the expectations hold at. A runner sets its clock to it.
- **`timeZone`** (an IANA name such as `Europe/London`) is the device's time zone, where the expectations depend on it, as Forecast's days do. A runner sets the device's zone to it.
- **`records`** are rows of the synced tables (`folders`, `projects`, `tags`, `tasks`, `task_tags`) with their column names, and optionally `settings`: a single object of the settings row's columns (such as `personal_folder_id` or `people_tag_id`), since that row always exists. Ids are short names; a runner gives each a fresh UUID, and replaces it wherever it appears (in `id` and in columns ending `_id`), so examples can run side by side against one database. An id that is already a UUID is kept as it is, for examples whose expected ids are worked out from it. Columns left out take their defaults. Times, such as `defer_until`, are UTC instants.
- **`completes`**, where given, is a task the user completes at the clock, along with the unfinished tasks beneath it. The expectations hold after that.
- **`created`** lists every task that completion creates: the next occurrence of a repeating task and the copies of the tasks beneath it, in any order, each with its links to tags. The ids are part of what is expected (see [ADR 0006](../docs/adr/0006-repeating-tasks.md)). `position` is not listed, since the server decides it.
- **`unavailable`** says, for each listed task, why it cannot be worked on now: `completed`, `dropped` (itself or with something it is in), `blocked` (waiting on an unfinished child), `deferred` (its own defer date, or that of an unfinished task it is beneath or of its project, is after the clock) and `paused` (its project is paused), in that order. A completed task has only `completed`, and otherwise a dropped one only `dropped`. An empty list means the task is available. A client checks the tasks it can show, completed ones included where a perspective shows Everything.
- **`perspectives`** says what a perspective (`inbox`, `projects`, `tags`, `flagged`, `personal`, `work`, `forecast` or `agendas`) shows with a sidebar selection and, optionally, a `visibility` (`available`, `remaining` or `everything`; left out, the perspective's default, which is `available` for Flagged and `remaining` for the others): its groups in order (a project or tag, by id, or `untagged` for Actionable's group of tasks with no tag), and each group's tasks in order with their depth in the hierarchy (1 at the top level, and always 1 in Tags, Flagged, Actionable and Agendas). Groups and tasks not listed must not appear. `inbox` and `flagged` have no sidebar, so their `selection` is empty, and each has one group, with the id `inbox` or `flagged`. They list tasks from the whole database, so runners compare only the example's own. Actionable (`personal` and `work`) always shows Available, and its selection is a tag or `untagged`. Agendas has a group per person (a tag beneath the People tag in `settings`), and its selection is a person. For Actionable and Agendas, `sidebar` also lists the sidebar's entries top to bottom, each with its depth. `forecast` has no sidebar or visibility; `sections` lists its headings top to bottom (`past`, `today`, a day's date such as `2026-11-18`, or `future`), and its groups are each heading's Due and Deferred tasks, with ids such as `today/due` and `future/deferred`, leaving out empty ones. Like Flagged it lists tasks from the whole database, so runners compare only the example's own, and leave out the headings that only other tasks fill (Today always stays).

Runners: `server/test/behaviour.test.ts`, `e2e/tests/web-behaviour.spec.ts` and `android/app/src/androidTest/kotlin/dev/salamifocus/BehaviourTest.kt`, which skips the perspectives and visibilities the phone does not have.
