---
status: accepted
date: 2026-11-22
status_note: "Ticket 17. The user accepted the recommended behaviour for repeating tasks on 21 November 2026. This records two choices in how it is built."
---

# How a repeating task creates its next occurrence

A task can repeat every month, either on a fixed schedule ("the 15th of every month") or a month after it was last done ("a month after I last got a haircut"). When the user completes it, a new task, the *next occurrence*, is created with its dates moved on. Two parts of how that works will look odd to someone reading the code, and both would be expensive to change later.

1. The next occurrence's id is not random. It is worked out from the id of the task that was completed.
2. A repeating task stores a time zone, even though ADR 0005 keeps time zones out of stored dates.

## 1. The next occurrence's id is worked out from the completed task

Every other new row gets a random id from the device that creates it (ADR 0003). Devices also work offline. The user might tick off "Pay the rent" on the laptop and again on the phone before either has synced. An upload can also be sent twice, when the server's reply is lost and the device tries again. Either way, the user must end up with exactly one next occurrence, not two.

**Decision.** The next occurrence's id is a name-based UUID (version 5) made from the text `successor:<id of the completed task>` and a fixed namespace (see `domain/src/recurrence.ts`). Copies of the tasks beneath it, and its links to tags, get their ids the same way. So every device that completes the same occurrence arrives at the same ids, and the copies it creates are the same rows, not rivals. The device shows the next occurrence straight away, even offline. The server works out the next occurrence for itself, rather than trusting what the device sent, and creates it only if no row with that id exists yet.

**Alternatives considered.**

- **Only the server creates the next occurrence.** This is the simplest option and needs no special ids. But a device that is offline would show nothing after a completion until it next synced, and the app is meant to work fully offline.
- **A random id plus a "next occurrence of" column, with the server keeping only the first one.** Two offline devices would each create their own next occurrence with a different id. The server would reject the second, so that device would show two copies of the task until it synced and one vanished. History would also record a rejection for something the user did normally.
- **Create the coming months' occurrences in advance.** Completing a task would then create nothing. But changing the task or its rule would mean finding and rewriting every future copy, and they would crowd the Everything view.

**Consequences.**

- Android (ticket 23) must work out the ids in exactly the same way: the same namespace, the same text and the same order of children. If the scheme ever changes, old and new devices would create different ids for the same completion and could produce duplicates.
- A completed task can only ever have one next occurrence. Reopening it removes that next occurrence, but only if nothing has been done to it since. Untouched means it still matches what completing the task would create; moving it up or down the list doesn't count as a change. Otherwise both tasks stay, and completing the reopened task again does not create a third. This is the second case where a row is actually deleted (ADR 0003).

## 2. A repeating task remembers the time zone it was set in

ADR 0005 stores defer and due dates as exact moments in time, with no record of the user's time zone. But "a month later" is a question about the calendar, and its answer depends on where you are. For example, 17:00 on 15 November in London is 17:00 UTC, but 17:00 on 15 April in London is 16:00 UTC, because the clocks have gone forward. Near midnight, even the date can differ from one zone to another.

**Decision.** When the user makes a task repeat, the device stores its time zone name (such as `Europe/London`) on the task with the rule. All the "a month later" arithmetic is done in that zone, so the server, the web client and Android all get the same dates. A fixed schedule also remembers its day of the month. That way, a task due on the 31st falls on 28 February and then goes back to 31 March.

**Alternatives considered.**

- **Do the arithmetic in UTC.** This needs no time zone. But due times would move by an hour twice a year in places with summer time. In zones far from UTC, such as New Zealand, a date near midnight would land on the wrong day.
- **Use the time zone of whichever device completes the task.** The server doesn't know that zone. Two devices in different zones would also work out different dates for the same occurrence, which has the same id on both (part 1), so they would conflict.
- **Store every date as a local date and time, with no zone (reversing ADR 0005).** This matches the calendar most naturally. But it means migrating every stored date and deciding which zone to use when checking whether a deferred task is available yet, all for a handful of repeating tasks.

**Consequences.**

- If the user moves to another time zone, a repeating task keeps counting in the old one. Its dates are still displayed in the device's own zone. To move a rule to the new zone, the user sets the task to not repeat and then back. Choosing a different repeat option also records the device's current zone.
- Android must do the same calendar arithmetic, including how it handles a time that doesn't exist because the clocks went forward (it uses the offset from before the change) and one that comes twice because they went back (it takes the first).
