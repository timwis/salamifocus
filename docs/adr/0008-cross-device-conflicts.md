---
status: proposed
date: 2026-12-24
status_note: "Proposed (ticket 34)"
---

# What happens when devices that have been apart disagree

Devices work offline, so two of them can change the same thing without either having seen the other's change. Every device ends up showing the same data whatever we do. What needs deciding is what that data is, and what the user is told.

**Decision.** Changes to different fields both stand. Where two changes cannot both stand, the server decides which does as it applies them, in the order they reach it, and records a *conflict*: a row in a synced `conflicts` table that says what met what. The desktop lists conflicts until the user has dealt with each one.

1. **Two changes to the same field: the last to reach the server stands.** The conflict holds the value it replaced, so the user can put it back.
2. **A change the server refuses is listed with the reason.** Two tasks each moved beneath the other would form a loop, so the second move is refused and that task stays where it was. Sync takes the refused change back on the device that made it, which without this would look as if it had never been made.
3. **Work is never finished or deleted by someone who had not seen it.** A task added on one device beneath something that another completed, dropped or deleted lands in the nearest place that is still open: beside what it was put in, further up if that is closed too, or in the Inbox if the project is. It does not matter which reached the server first. Folders, projects and tags put inside a deleted folder or tag likewise go to the nearest one left. Each is listed with where it was put and what became of that. If what it was in is reopened, it goes back, unless it has been moved again since.
4. **A change to something deleted: the deletion stands, and the change is kept on the deleted item.** This holds whichever reached the server first. The conflict offers to undo the deletion, which brings back everything that deletion took, with the change. A tag put on a task after the tag was deleted is held in the conflict instead, since a deleted tag is on no tasks, and is put back in the same way.
5. **Finished twice in different ways: the first stands.** If one device completes something and another drops it, whichever reaches the server second is listed as refused.
6. **Reopening a task brings back what it is in**, since a task cannot be to do inside something finished. If another device had finished that without this one knowing, each thing brought back is listed.

## Alternatives considered

- **The change made last stands, going by the devices' clocks.** This is often what the user would choose, but the result then depends on clocks that can be wrong. It is also harder to follow. History is in the order the server applied changes, and a run of offline edits would each lose separately to one made after them. Since whatever loses is listed and can be put back, the simpler rule costs a key press at worst.
- **Hold the later change back until the user chooses.** Nothing would be replaced without being asked, but the phone has nowhere to ask, and the device that made the change would see it undone meanwhile.

## Consequences

- To know what a device had not seen, the server compares what the device's copy held with what is there now. The desktop therefore sends the whole row as it was before each change (`trackPrevious: true`), not only the fields it changed. The phone still sends only the changed fields, which is enough for a change to the same field.
- A value counts as an edit that can be lost only if one of the user's own operations set it (`editsOf` in `domain/src/conflicts.ts`). A transcript that became a title is not one, and neither is an item's place among its siblings.
- Something that uses the application directly, as the API will, does not say what it had seen, so nothing it overwrites is listed. It can pass `seen` with an operation if it needs that. A device that later overwrites its change does raise a conflict.
- Only a refusal of something a device has already shown as done is listed. A caller that is waiting for the answer gets the refusal and can act on it.
- An operation that finishes or deletes something says which unfinished tasks its device knew were inside. Completing and deleting write a row for each, which is enough; dropping writes only its own row, so the desktop puts their ids in the operation's metadata (`beneath`). Something that uses the application directly and leaves this out takes everything along, as before.
- Undoing a deletion (`undo_deletion`) works from the change records of the operation that deleted the item. Each thing goes back where it was, or to the nearest place left, which is listed as in 3. Tasks left in something that was dropped before it was deleted stay in it. If it was finished on another device after it was deleted, any task in it still to do is taken out and listed. So far it is offered only for conflicts.
- One gap is left. A tag put on a task on one device, before the task is deleted by another that did not know of it, is not listed, because a device does not say which tags it saw on what it deletes. The tag stays on the deleted task and comes back with it.
- The phone receives conflicts but does not show them.
