# Desktop key bindings

The web client is meant to be used from the keyboard. This is the reference for what each key does. Press **?** in the app for a summary; when a binding changes, change it here and in `web/src/Shortcuts.tsx`.

## Rules

- **Regions.** The screen has up to three regions: perspective navigation, the perspective's sidebar, and the main outline. Each region is one stop in the Tab order. **Tab** and **Shift+Tab** move between regions, and arrow keys move within one.
- **Plain keys are commands only when you are not typing.** Single-letter and digit commands are ignored while a text field has focus.
- **Avoid browser and OS shortcuts.** Bindings do not use Cmd or Ctrl with letters (new tab, find, reload, close), and do not use F6 or Alt+letter, which browsers and Linux desktops claim. Back and Forward stay the browser's: Cmd+← / Cmd+→ on macOS, and Alt+← / Alt+→ on Linux.
- **Moving things is the same everywhere.** Alt+↑ / Alt+↓ move the current item among its siblings, and **]** / **[** move it in or out a level. On macOS, where a browser has no use for them, Alt+→ / Alt+← do the same as ] / [.
- **Escape** abandons the edit in progress. **Enter** saves it.
- **Where the keys go.** The region with keyboard focus has an accent line along its top, and its current row is outlined in blue. In other regions the current row and selection stay marked in grey.
- **Focus is never lost.** It starts in the perspective when the app opens, and stays in the app through Back and Forward. When the current row disappears, the row now in its place becomes current, and an emptied region keeps focus itself. Closing the capture box, Settings, the shortcuts, the conflicts or an item's history goes back to the region they were opened from.
- **The mouse keeps the keys working.** Clicking a perspective opens it with focus in its sidebar (or its outline, if it has no sidebar). Clicking empty space in a region puts focus back on that region's current row.

## Everywhere

| Key | Action |
|---|---|
| 1 | Go to Inbox |
| 2 | Go to Projects (focus goes to the sidebar) |
| 3 | Go to Tags (focus goes to the sidebar) |
| 4 | Go to Actionable — Personal (focus goes to the sidebar) |
| 5 | Go to Actionable — Work (focus goes to the sidebar) |
| 6 | Go to Flagged |
| 7 | Go to Forecast |
| 8 | Go to Agendas (focus goes to the sidebar) |
| Tab / Shift+Tab | Next / previous region |
| V / Shift+V | In Inbox, Projects, Tags, Flagged and Agendas: show the next / previous of **Available**, **Remaining** and **Everything** (see [Visibility](#visibility)) |
| C | Capture to the Inbox without leaving where you are. Enter saves and clears the box for the next one; Enter on an empty box or Escape closes it. The **+ Capture** button does the same |
| , | Settings: choose the folder Actionable — Personal and Actionable — Work each show, and the People tag for Agendas. A choice is saved as soon as it is made; Escape or **Done** closes Settings. The **Settings** button does the same |
| ! | Show the conflicts: changes made on one device that met something done on another (see [Conflicts](#conflicts)). The button in the header, there while any are left, does the same |
| ? | Show the keyboard shortcuts. ↑ and ↓ scroll them if they do not fit; Escape, ? or **Done** closes them. The **Shortcuts** button does the same |

## Conflicts

Devices that have been apart can change the same thing. Both changes stand where they can, as when one renames a task and the other gives it a due date. Where they cannot, nothing is lost silently: the header says how many conflicts there are, and **!** lists them, oldest first, each with what was done on each device and when. They are kept on this device too, so they can be dealt with offline.

- **Two changes to the same thing.** The one that reached the server last stands on every device. **Restore what was replaced** puts the other back.
- **A change that could not be done.** It is listed with what it would have changed and why it was refused: for example, two tasks each moved beneath the other, of which only the first to reach the server is.
- **Something moved so that it is not lost.** A task added on one device to something completed, dropped or deleted on another goes to the nearest place still open, or to the Inbox if its project has gone. If it was deleted, **Undo the deletion** brings that back, with the task in it again. If it was completed or dropped, reopening it puts the task back in it.
- **A change to something deleted.** It stays deleted, with the change kept. **Undo the deletion** brings it back with the change, along with everything else that deletion took.
- **Something brought back.** Reopening a task also reopens what it is in. This is listed when that had been completed or dropped on another device, unknown to the one that reopened the task.

**Dismiss** leaves everything as it is. Either way the conflict goes from the list, on every device. **History** shows everything that has happened to the item.

| Key | Action |
|---|---|
| Tab / Shift+Tab | Next / previous button |
| ↑ / ↓ | Scroll |
| Escape | Close |

## Visibility

Inbox, Projects, Tags, Flagged and Agendas can show more or less of the system. The choice is shown above the outline, kept in the address (so a reload keeps it), and remembered for each perspective while the app is open. Flagged starts at Available, the others at Remaining. In the Inbox, Everything shows the completed and dropped tasks that never got a project or a tag, so one dropped there can still be found and restored.

- **Available**: only tasks that can be worked on now. Blocked and deferred tasks, and tasks in paused projects, are left out; a deferred task joins when its date arrives. A prerequisite whose parent is left out is shown where the parent was. Since only part of each project is shown, the keys that move a task do nothing here, a new task goes at the end of its project, and a paused or deferred project takes no new tasks (they would not be shown). A task you are editing stays until you stop, even when an edit (such as a defer date) means it is no longer available.
- **Remaining**: every unfinished task, blocked and deferred ones and those in paused projects included.
- **Everything**: completed and dropped tasks as well, each in its place, struck through and marked **Completed** or **Dropped** with the day and time. Completing or dropping a task here leaves it in place.

Clicking a choice does the same as V, without moving keyboard focus.

## Actionable

Actionable — Personal and Actionable — Work (**Personal** and **Work** in the navigation) show the tasks you can work on now in one part of your life: the folder chosen for it in Settings, and every folder and project inside it. The folder is remembered by identity, so renaming or moving it keeps it chosen. Only available tasks are shown (there is no visibility choice), as individual actions without their project's nesting.

Tasks are grouped by tag, under headings with the tag's full path, in sidebar order; within a group the oldest task comes first, so long-lingering tasks stay at the top. A task with several tags appears under each of them, and completing it removes every appearance. Available tasks with no tag come last, under **Untagged**. Groups come and go as tasks are completed, deferred, blocked or become available; when the current task leaves, the task now in its place becomes current. Rows show the task's project and tags, and are edited and completed as in any outline.

The sidebar shows only the tags that have available tasks here, with the tags above them needed to reach them, and then **Untagged** if any available task has no tag. Tags join and leave it as tasks become available or stop being so. The selected tag stays, even once it has nothing available, until you move off it. With nothing selected, every group shows; selecting a tag shows the groups for it and every tag beneath it, and selecting **Untagged** shows only the tasks with no tag. Tags are created, renamed and moved in the Tags perspective, not here.

| Key | Action |
|---|---|
| ↑ / ↓, Home / End | Move and select that entry |
| Cmd+↑ / Cmd+↓ on macOS, Ctrl+↑ / Ctrl+↓ on Linux | Move without changing the selection |
| Space | Select the entry, or clear the selection (showing every group) if it is already selected |
| → / ← | Expand or collapse a tag, or go to its first child or its parent |

## Forecast

Forecast shows, in one list, what is overdue, what is due and what is deferred until each of the coming days. Its headings are **Past** (unfinished tasks whose due date is before today), **Today** (always shown, even with nothing on it), a heading for each of the next 14 days that has a task due or a defer date falling on it, and **Future** for everything later. Under each, **Due** lists the tasks due then and **Deferred** those deferred until then, earliest first, so a deadline is never mistaken for a defer date.

Tasks are placed by the dates they have in effect, including those of a task they are beneath or their project. A task appears on each day one of its dates falls on, and once, under Due, when both fall on the same day. A defer date before today places nothing, since the task is no longer deferred. Completed tasks are not shown, and there is no visibility choice: blocked tasks, tasks still deferred and those in paused projects are shown muted, with the reason. Under a day's heading, the date that placed a task there shows as just its time; under Past and Future it shows in full.

Days are those of the device's time zone, and the list moves on by itself at midnight. ↑ and ↓ move between tasks, passing over the headings. Rows are edited as in any outline: F flags, Space completes, P and T change the project and tags, and Enter opens the editor, where the defer and due dates can be changed. A task you are editing stays where it is until you stop, even past midnight; it then moves to wherever its new dates place it, and stays current there. Tasks are not added in Forecast.

## Agendas

Agendas shows everything involving each person, for when you meet them. Choose the People tag in Settings (**,**): each tag beneath it is a person, and they can be nested in groups ("Family : Mum"). Like the folders, the People tag is remembered by identity, so renaming or moving it keeps it chosen.

Tasks carrying a person's tag are grouped under that person, with the path below People as the heading, in sidebar order; within a group the oldest task comes first. It starts at **Remaining**, so a deferred or blocked follow-up stays on the person's agenda while it is missing from Actionable and Flagged. A task with two people appears under each, and its other tags (such as @Computer) stay on the row. Tasks are edited and completed as in any outline; new ones are added elsewhere and tagged with the person.

The sidebar shows only the people with tasks shown here, with the groups above them needed to reach them, so someone with nothing left to discuss drops out of it. The selected person stays until you move off them. With nobody selected, every person's agenda shows; selecting a person shows only theirs, and selecting a group shows each person in it. People are created, renamed and moved in the Tags perspective.

| Key | Action |
|---|---|
| ↑ / ↓, Home / End | Move and select that person |
| Cmd+↑ / Cmd+↓ on macOS, Ctrl+↑ / Ctrl+↓ on Linux | Move without changing the selection |
| Space | Select the person, or clear the selection (showing everyone) if they are already selected |
| → / ← | Expand or collapse a group, or go to its first person or its parent |

## Perspective navigation

| Key | Action |
|---|---|
| ↑ / ↓ | Previous / next perspective, staying in the navigation |
| Enter | Open the perspective and move focus into it |

## Projects sidebar

Folders, projects and single-action lists. Selecting a folder shows every project inside it.

| Key | Action |
|---|---|
| ↑ / ↓, Home / End | Move and select only that item |
| Shift+↑ / Shift+↓ | Move and add the item to the selection |
| Cmd+↑ / Cmd+↓ on macOS, Ctrl+↑ / Ctrl+↓ on Linux | Move without changing the selection (macOS keeps Ctrl+arrows for Mission Control) |
| Space | Add or remove the item from the selection |
| → | Expand a folder, or go to its first item |
| ← | Collapse a folder, or go to the folder containing the item |
| Enter or F2 | Rename |
| N | New project |
| S | New single-action list |
| F | New folder |
| P | Pause the project or single-action list, or resume it if it is paused |
| E | Complete the project, or reopen it if it is completed. Not for single-action lists |
| D | Drop the project or single-action list, or restore it if it is dropped |
| Delete or Backspace | Delete the project or single-action list and its tasks, or an empty folder |
| H | Show the item's history: every change to it, with the values before and after, who made it and when |
| Alt+↑ / Alt+↓ | Move the item up or down among its siblings |
| ] | Move the item into the folder just above it |
| [ | Move the item out of its folder |

A new item goes at the end of the focused folder, or just after the focused project or list.

A completed project, and a dropped project or list, leave Available and Remaining, with their tasks, and are listed only under Everything, marked **Completed** or **Dropped**. Nothing can be added or moved into them.

- Completing a project with unfinished tasks asks first, then completes them all with it (Enter) or nothing (Escape); the question says how many repeating tasks among them will stop repeating. What was dropped in it stays dropped. A single-action list is never completed. Reopening the project leaves its tasks completed; marking one of them unfinished reopens the project too.
- Dropping a project changes none of its tasks: they count as dropped while it is, and restoring it brings them back as they were.

A project brought back is paused again if it was paused.

Deleting a project or list takes it and every task in it out of every view; they are kept in history. With any tasks in it, you are asked first: delete them all (Enter) or nothing (Escape). The question says how many repeats will end.

A folder can be deleted only when it is empty: one holding any folder, project or list, completed and dropped ones included, stays and says so. A folder chosen for Actionable stops being chosen when it is deleted.

A paused project stays in the sidebar, marked **Paused**, and can still be selected and edited. None of its tasks is available until it is resumed: they show under Remaining and Everything, never under Available. Its heading in the outline says **Paused**, and elsewhere (in Tags) its tasks say **Project paused**.

With the mouse, click selects, Cmd/Ctrl+click adds or removes an item, and Shift+click selects a range. Double-click renames. The **+ Project**, **+ List** and **+ Folder** buttons below the sidebar do the same as N, S and F, and the **Pause** or **Resume**, **Complete** or **Reopen**, **Drop** or **Restore**, **Delete** and **History** buttons do the same as P, E, D, Delete and H for the current item.

## Tags sidebar

Tags nest to any depth. One tag is selected at a time; selecting it covers its descendants too.

| Key | Action |
|---|---|
| ↑ / ↓, Home / End | Move and select that tag |
| Cmd+↑ / Cmd+↓ on macOS, Ctrl+↑ / Ctrl+↓ on Linux | Move without changing the selection |
| Space | Select the tag, or clear the selection if it is already selected |
| → | Expand a tag, or go to its first child |
| ← | Collapse a tag, or go to its parent |
| Enter or F2 | Rename |
| N | New tag, just after the current one (after its children, if it has any) |
| Alt+↑ / Alt+↓ | Move the tag up or down among its siblings |
| ] | Move the tag inside the tag just above it |
| [ | Move the tag out of its parent |
| Delete or Backspace | Delete the tag, taking it off its tasks |
| H | Show the tag's history: every change to it, with the values before and after, who made it and when |

Deleting a tag leaves its tasks as they are, without it; one left with no tag waits in the Inbox again. With tags beneath it, you are asked first: they are deleted with it (Enter) or nothing is (Escape). The People tag, deleted, stops being chosen.

With the mouse, click selects and double-click renames. The **+ Tag**, **Delete** and **History** buttons do the same as N, Delete and H.

## Outline

The task rows of the current perspective. Inbox lists every unfinished task that still lacks a project (a single-action list counts) or a tag, oldest first; once it has both it leaves, and the row now in its place becomes current. In Projects, each selected project has a heading row, and a task nested beneath another (one of its prerequisites) is indented under it, to any depth. Nesting only happens within a project, so indenting does nothing in Tags or the Inbox. A task with an unfinished task beneath it (not dropped) waits on it: its row is marked **Blocked**. Completing its last unfinished child makes it available, but it still needs completing itself. Siblings never wait on each other, whatever their order, and a child never waits on its parent. A deferred task is marked **Deferred until** its date, and so is every task beneath it (a deferred project defers all of its tasks); it comes back by itself when the date arrives, even with the app left open or offline. A deferred child still blocks its parent. A due date is shown on the row as **Due**, highlighted in red once it has passed (on a project heading too), and never changes whether a task can be worked on; a task beneath another, or in a project with a due date, shows the earliest of those due dates. Flagged lists the flagged tasks the visibility shows, oldest first, each with its project, tags and dates; a flagged task that is deferred, or blocked by a new prerequisite, keeps its flag and comes back by itself when it is available again. Tasks are not added in Flagged: flag them where they are. In Tags, each tag in the selected branch that has tasks has a heading row with its full path, such as "@Computer : Shallow work : Low energy"; a task carrying several of those tags appears under each, and completing it removes every appearance.

| Key | Action |
|---|---|
| ↑ / ↓, Home / End | Previous / next row, first / last row |
| Enter | Edit the task, starting in its title. On a project heading: edit the project's dates |
| P | Edit the task's project |
| T | Edit the task's tags |
| D | On a project heading: drop the project, or restore it. On a task: drop it, that is, decide against it without doing it. It leaves Available and Remaining, and every task beneath it counts as dropped with it. A repeating task asks first: **Skip this occurrence** (Enter), which creates the next one, or **Drop completely**. On a dropped task, under Everything: restore it (Space does the same), which brings back what was beneath it as it was; inside something else that was dropped, you are asked before that is restored too. A completed task is left as it is |
| Delete or Backspace | On a project heading: delete the project, as in the sidebar. On a task: delete it: no view shows it again, though it is kept in history. With tasks beneath it, you are asked first, and they are deleted with it (Enter) or nothing is (Escape). A task whose repeat is still running asks too, since deleting it ends the repeat |
| F | Flag the task, or take its flag away if it is flagged. A flag says you intend to do the task now; it stays while the task is deferred or blocked, and the tasks beneath it are not flagged with it. Flagged rows show an orange flag at their end, which can be clicked to do the same |
| Space | On a project heading: complete or reopen the project, as E does in the sidebar, or restore a dropped one. On a task: complete it. It leaves the outline (except under Everything) and the row now in its place becomes current. With unfinished tasks beneath it, you are asked first, then they are all completed together (Enter) or nothing is (Escape); the question says how many repeating tasks among them will stop repeating. Marking it unfinished again leaves those completed. On a dropped task, under Everything: restore it, as D does. On a completed task, under Everything: mark it unfinished again, with any completed task it is beneath, since that cannot be done without it. A repeating task's next occurrence goes away with its completion, unless it has been changed since: then you are asked first, and both are kept (Enter) or the task stays completed (Escape) |
| H | On a project heading: show the project's history, as in the sidebar. On a task: show its history: its original capture exactly as it was typed (or its recording and transcript), then every change with the values before and after, who made it and when. The arrow and page keys scroll it; Escape or **Done** closes it. The changes come from the server, so they are listed only while it can be reached. **History** in the task's editor does the same |
| L | Play the recording of a voice capture, or stop it. A voice capture's row says **Recording not uploaded yet** until the phone has uploaded it, and then offers **Play recording**, which can be clicked to do the same. The task's editor shows that it was captured by voice, with a player that can be moved through |
| Alt+↑ / Alt+↓ | Move the task, with its children, up or down among its siblings. The order is for your reading only; it never makes one task wait for another |
| ] | Indent: make the task a prerequisite of the task above it at the same level (it becomes that task's last child). Its own children come with it |
| [ | Outdent: move the task out of its parent, to just after it. Its own children come with it |
| N | New task straight after the current row and its children, beneath the same parent (on a project heading: at the top of that project). In Tags, it goes at the end of the current row's tag group, carries that tag, and waits in the Inbox until it has a project. Enter saves it and starts another; Enter on an empty row or Escape stops. The **+ New task** button does the same |

### Editing a task

The task's fields, in order: title, project, tags, defer until, due, repeat, then note. Each field is saved when you leave it, except the project and tags, which are kept when you leave them and saved when you stop editing (so a task you are editing does not vanish from the outline when it gets both in the Inbox, or loses the selected tag in Tags).

| Key | Action |
|---|---|
| Tab / Shift+Tab | Next / previous field, keeping the change (wraps round) |
| Enter in the title | Save and stop editing (a blank title is refused) |
| Typing in project | Lists the projects and single-action lists whose name or folder path contains what you typed, then **New project** with that name (unless one already has it) |
| ↑ / ↓ in project | Choose among the listed projects |
| Enter in project | Put the task in the chosen project, at the end (out of any parent, but with its own children still beneath it); with nothing typed, save and stop editing |
| Enter on **New project** | Ask which folder it goes in: type to list folders by name or path, or, before typing anything, choose **No folder**. Enter picks one, Tab picks one and moves to the next field, Escape goes back to the name. The project is created at the end of that folder when you stop editing |
| Backspace in empty project | Take the task out of its project; its children go with it |
| Typing in tags | Lists the tags whose name or path contains what you typed |
| ↑ / ↓ in tags | Choose among the listed tags |
| Enter in tags | Add the chosen tag; with nothing typed, save and stop editing |
| Backspace in empty tags | Remove the last tag |
| Typing in defer until or due | Shows the date it means beside the field, or **Not a date**. Counts from today: "1 week", "3 days", or 3d, 2w, 1m (a month), 1y. Also "today", "tomorrow", a weekday ("fri", "next friday") and dates ("1 Dec", "1/12", "2027-01-04"), each with an optional time ("tomorrow 9am"). Without a time, a defer date means the start of that day and a due date 17:00, in your time zone |
| Enter or Tab in defer until or due | Save the date (and, with Enter, stop editing). Not a date: stays in the field until it is one, is emptied, or Escape abandons it. Clicking away from the editor discards it, keeping the date the field had |
| Empty defer until or due | Clears the date |
| ← / → or ↑ / ↓ in repeat | Choose **Doesn’t repeat**, **Monthly on schedule** or **Monthly after completion** (see [Repeating tasks](#repeating-tasks)) |
| Enter in repeat | Save and stop editing |
| Enter in the note | New line |
| Cmd+Enter on macOS, Ctrl+Enter on Linux, in the note | Save and stop editing |
| Escape | Abandon the field you are in and stop editing; fields you already left stay saved |

### Repeating tasks

A task can repeat monthly. Its row says **Repeats monthly** or **Repeats monthly after completion**, and completing it creates the next occurrence just after it, so the completed one stays under Everything with when it was done. The next occurrence has the same title, note, project, parent task, tags and repeat, and an unfinished copy of each task beneath it, but not the flag. Completing a task that does not repeat ends the repeats beneath it: no next occurrence is made inside finished work.

- **Monthly on schedule** keeps the day of the month however late an occurrence is done: rent due on the 15th and paid on the 18th is next due on the 15th. Months missed entirely are skipped, not owed: the next occurrence is the first date on the schedule after the day it was done. A day that a month does not have falls on its last day, and later months go back to it (31 Jan, 28 Feb, 31 Mar).
- **Monthly after completion** counts a month from the day it was done, at the same time of day.

The date that repeats is the due date, or the defer date when there is no due date; the other date moves with it, the same number of days apart. With neither, the next occurrence is deferred until a month after it was done. Dates are counted in the time zone the repeat was chosen in. While you edit a repeating task, the editor says where it goes if you complete it now: the next three dates on a schedule, or the next one after completion. Completing the same occurrence on two devices, or an upload sent twice, still creates only one next occurrence.

Marking a completed occurrence unfinished again takes its next occurrence away, with the copies beneath it, as long as nothing has been done to them since (moving it among its siblings aside). If something has, you are asked first, and both are kept. Editing the completed occurrence itself, such as adding a note to it, also counts, since the next occurrence no longer matches what completing it would now make. An occurrence has only one next occurrence: completing it again after that creates no other.

### Editing a project's dates

A project's heading shows its own defer and due dates. Enter on the heading (or double-click) opens two fields, **Defer project until** and **Project due**, which read dates as a task's do. Every task in the project is deferred until the project's date, as well as any of its own, and is due by the project's due date if that is earlier than its own.

| Key | Action |
|---|---|
| Tab / Shift+Tab | The other field, saving this one |
| Enter | Save and stop editing. Not a date: stays in the field, as in a task's date fields |
| Empty field | Clears that date |
| Escape | Abandon the field you are in and stop editing |
