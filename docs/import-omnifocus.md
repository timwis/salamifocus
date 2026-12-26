# Importing from OmniFocus

How to move the work still to be done out of OmniFocus. [ADR 0002](adr/0002-omnifocus-migration-source.md) explains the export format. Importing only reads from OmniFocus and never changes it, so it can be tried as often as needed before switching over.

## 1. Export

On a Mac with OmniFocus open, from this repository's root:

```sh
osascript > ~/omnifocus-export.json <<EOF
tell application "OmniFocus"
  tell default document
    evaluate javascript (read POSIX file "$PWD/investigation/omnifocus/scripts/export.js" as «class utf8»)
  end tell
end tell
EOF
```

The file holds every task, note and attachment in the database. Keep it private, and out of this repository.

It leaves out some things OmniFocus knows, such as rich text in notes and custom perspectives, so keep an OmniFocus backup as well.

## 2. Import

With the development stack running and the server started at least once:

```sh
pnpm --silent --filter @salamifocus/server import-omnifocus < ~/omnifocus-export.json
```

On a deployed server, from the computer that has the file:

```sh
ssh <server> docker exec -i salamifocus node server/src/cli/import-omnifocus.ts < ~/omnifocus-export.json
```

Everything is imported in one go, or nothing is. Signed-in clients then receive it like any other change.

The command prints a report. To keep it, add `> import-report.txt` to the end of the command; it names tasks and projects, so keep it private too.

## What arrives

- Folders, projects and single-action lists, nested and in the same order, with projects on hold paused. Projects outside any folder come after the folders.
- The tag hierarchy.
- Unfinished tasks with their nesting, tags, defer and due dates, flags, notes and added dates. Those in the OmniFocus Inbox are in the Inbox.

Completed and dropped items are left out, and counted in the report.

Whatever salamifocus cannot keep as it was is listed in the report against each item it affects:

- **Not imported:** repeats, attachments, links to files, planned dates, estimated durations, a project's note, tags and flag (a note is printed in full), and a project or parent chosen in the OmniFocus Inbox but not yet cleaned up.
- **Works differently:** sequential projects and groups, whose tasks can all be available at once here; tags on hold or dropped, which are ordinary tags here; projects and groups that complete themselves; and tasks flagged only by what they are in.
- **Shows up somewhere new:** tasks in a project with no tag, which are also in the Inbox here until they are given one.

The report ends with what is never kept for any item, such as rich text in notes.

Defer and due dates become fixed moments ([ADR 0005](adr/0005-dates-are-instants.md)), read in the time zone of the computer that made the export.

In each item's history, the import is its first entry.

## Importing again

Every item's id is worked out from its id in OmniFocus, so importing the same database into an empty system always gives the same result. While anything from an earlier import is still there, even deleted, another import of the same database is refused.

## Afterwards

Choose the folders that Actionable — Personal and Actionable — Work show, and the People tag that Agendas groups by. The import does not guess these.
